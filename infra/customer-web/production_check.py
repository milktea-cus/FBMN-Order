#!/usr/bin/env python3
"""Validate the reviewed package, production Pages target and read-only smoke."""
import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from package_pwa import REQUIRED, MAX_FILE, MAX_TOTAL, MAX_FILES, PUBLIC_FILES
from production_gate import expected_push_state

ORIGIN = "https://tando-web-4kk.pages.dev"
ACCOUNT = "5ee87140bed4c1c37a2f66dfee6436eb"
PROJECT = "tando-web"
# Public Pages rejects the default Python-urllib user agent (HTTP 403),
# whereas the ordinary Chrome client serves the exact reviewed bytes.
# Scope these browser-compatible headers to the canonical public Pages host.
PAGE_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36"
ROOT = Path(__file__).resolve().parents[2]

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def request(url, headers=None, data=None, limit=MAX_FILE):
    req = urllib.request.Request(url, headers=headers or {}, data=data)
    if url.startswith(ORIGIN + "/"):
        req.add_header("User-Agent", PAGE_USER_AGENT)
        req.add_header("Accept-Encoding", "identity")
        req.add_header("Cache-Control", "no-cache")
    opener = urllib.request.build_opener(NoRedirect())
    try:
        response = opener.open(req, timeout=30)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        body = response.read(limit + 1)
        require(len(body) <= limit, "response exceeds limit")
        return response.status, response.headers, body

def verify_public_pages(directory):
    directory = Path(directory)
    for name, _ in PUBLIC_FILES.values():
        local = directory / name
        source = ROOT / "infra/customer-web/public" / name
        require(local.is_file() and not local.is_symlink()
                and 0 < local.stat().st_size <= 64 * 1024
                and local.read_bytes() == source.read_bytes(),
                "missing or modified public legal resource: " + name)

def verify_live_public_pages(directory):
    for path, (name, mime) in PUBLIC_FILES.items():
        status, headers, body = request(ORIGIN + path, limit=64 * 1024)
        require(status == 200 and body == (Path(directory) / name).read_bytes(),
                "production public legal resource differs: " + path)
        require(mime in headers.get("Content-Type", "").lower()
                and "no-store" in headers.get("Cache-Control", "").lower(),
                "incorrect public legal resource headers: " + path)

def verify_package(directory):
    directory = Path(directory).resolve()
    worker = (directory / "tando-sw.js").read_text(encoding="utf-8")
    match = re.search(r'const VERSION = "([a-f0-9]{64})";', worker)
    require(match is not None, "missing worker version")
    version = match[1]
    prefix = "/_tando/" + version + "/"
    receipt = re.search(r"^const ASSETS = new Map\((.*)\);$", worker, re.M)
    require(receipt is not None, "missing worker asset receipt")
    entries = json.loads(receipt[1])
    require(isinstance(entries, list) and 1 <= len(entries) <= MAX_FILES, "invalid receipt size")
    paths = set()
    total = 0
    for path, entry in entries:
        require(path not in paths and (path == "/" or (
            path.startswith(prefix) and re.fullmatch(r"[A-Za-z0-9_./-]+", path)
            and all(part not in ("", ".", "..") for part in path[1:].split("/")))), "invalid asset path")
        paths.add(path)
        local = directory / ("index.html" if path == "/" else path[1:])
        require(local.is_file() and not local.is_symlink(), "missing static asset")
        require(1 <= local.stat().st_size == entry["size"] <= MAX_FILE, "invalid asset size")
        require(hashlib.sha256(local.read_bytes()).hexdigest() == entry["sha256"], "asset hash mismatch")
        total += entry["size"]
    require(total <= MAX_TOTAL, "package too large")
    expected = {"/", *(prefix + name for name in REQUIRED - {"index.html"}),
                prefix + "canvaskit/canvaskit.wasm", prefix + "icons/apple-touch.png"}
    require(expected <= paths, "required offline/auth/PWA assets missing")
    actual = {p.relative_to(directory).as_posix() for p in directory.rglob("*") if p.is_file()}
    require(actual == {("index.html" if p == "/" else p[1:]) for p in paths}
            | {"tando-sw.js", "_routes.json", "_headers"}
            | {name for name, _ in PUBLIC_FILES.values()}, "unexpected packaged files")
    verify_public_pages(directory)
    html = (directory / "index.html").read_text(encoding="utf-8")
    require('<meta name="tando-asset-base" content="' + prefix + '">' in html
            and all('src="' + prefix + name + '"' in html for name in (
                "tando_auth.js", "tando_offline.js", "tando_capabilities.js")), "missing versioned browser bridges")
    require(json.loads((directory / "_routes.json").read_text()) ==
            {"version": 1, "include": ["/api/v1", "/api/v1/*"], "exclude": []}, "incorrect Functions routing")
    require((ROOT / "docs/lot11f-production.md").is_file()
            and (ROOT / "infra/customer-web/functions/api/v1/[[path]].js").is_file(), "missing rollback runbook or proxy")
    return prefix

def expected_revision():
    revision = os.environ.get("GITHUB_SHA", "")
    require(re.fullmatch(r"[a-f0-9]{40}", revision), "missing exact build SHA")
    return revision

def expected_api_revision():
    revision = os.environ.get("TANDO_API_REVISION", "")
    require(re.fullmatch(r"[a-f0-9]{40}", revision), "missing verified live API revision")
    return revision

def verify_live_api(origin, revision):
    status, headers, body = request(origin + "/healthz", limit=65536)
    require(status == 200 and headers.get("X-Tando-Revision") == revision
            and json.loads(body) == {"status": "ok", "service": "tando-api"},
            "live Compute revision differs from reviewed main")

def verify_project(expected_api):
    require(re.fullmatch(r"https://[a-z0-9-]+(?:\.[a-z0-9-]+)*\.prisma\.build", expected_api or ""),
            "missing approved API origin")
    verify_live_api(expected_api, expected_api_revision())
    token = os.environ.get("CLOUDFLARE_API_TOKEN", "")
    require(bool(token), "missing Pages deployment token")
    status, _, body = request("https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT + "/pages/projects/" + PROJECT,
                              {"Authorization": "Bearer " + token}, limit=2*1024*1024)
    require(status == 200, "Pages project read failed")
    envelope = json.loads(body)
    require(envelope.get("success") is True, "Pages project read failed")
    project = envelope["result"]
    require(project.get("name") == PROJECT and project.get("subdomain") == ORIGIN.removeprefix("https://")
            and project.get("production_branch") == "main" and project.get("source") is None, "wrong Pages project or branch")
    env = project.get("deployment_configs", {}).get("production", {}).get("env_vars") or {}
    require(env.get("TANDO_API_ORIGIN", {}).get("type") == "plain_text"
            and env["TANDO_API_ORIGIN"].get("value") == expected_api, "incorrect Pages API binding")
    auth = env.get("TANDO_AUTH_ORIGIN", {})
    require(auth.get("type") == "plain_text" and re.fullmatch(r"https://[A-Za-z0-9.-]+", auth.get("value") or ""),
            "missing Pages auth origin")
    require(env.get("TANDO_WEB_PUSH_EDGE_KEY", {}).get("type") == "secret_text", "missing encrypted Pages push binding")
    # Empty login is rejected before provider/network mutation; proves the
    # configured upstream's exact Origin contract without test credentials.
    status, headers, body = request(expected_api + "/api/v1/auth/login", {
        "X-Tando-Client": "web", "Origin": auth["value"], "Content-Type": "application/json"
    }, b"{}", limit=65536)
    require(status == 400 and "application/json" in headers.get("Content-Type", ""), "upstream auth origin rejected")
    require(isinstance(json.loads(body).get("error"), str), "unexpected upstream auth response")
    # Auto-release must not activate a new build without an authenticated
    # ready-state proof from the existing production edge. An explicit owner
    # command remains the recovery path if that old edge needs repair; the
    # exact authorized push state is still mandatory in post-upload smoke.
    verify_automatic_push_preflight(os.environ, expected_api_revision())
    print("Production Pages target and upstream auth contract verified")

def verify_edge_proof(revision, expected_state="ready"):
    require(expected_state in ("ready", "paused"), "invalid expected Web Push state")
    status, headers, body = request(ORIGIN + "/api/v1/release-check", {"X-Tando-Client": "web"}, limit=4096)
    require(status == 200 and "no-store" in headers.get("Cache-Control", ""),
            "Pages-to-Compute issuer authentication failed")
    proof = json.loads(body)
    require(proof.get("revision") == revision, "Pages is serving a different Compute revision")
    require(proof.get("webPush") == expected_state,
            "Web Push state differs from explicitly authorized " + expected_state + " mode")

def verify_automatic_push_preflight(env, revision):
    if env.get("GITHUB_EVENT_NAME") == "workflow_run":
        verify_edge_proof(revision, "ready")

def smoke(directory, expected_state="ready"):
    prefix = verify_package(directory)
    directory = Path(directory)
    # The canonical production host (never deployment/preview alias) must
    # serve the exact new asset bytes and the appropriate cache/MIME policy.
    for path, mime, cache in [
        ("/", "text/html", "no-cache"),
        ("/tando-sw.js", "javascript", "no-cache"),
        (prefix+"manifest.webmanifest", "application/manifest+json", "immutable"),
        (prefix+"tando_auth.js", "javascript", "immutable"),
        (prefix+"tando_offline.js", "javascript", "immutable"),
        (prefix+"tando_capabilities.js", "javascript", "immutable"),
        (prefix+"canvaskit/canvaskit.wasm", "application/wasm", "immutable"),
    ]:
        local = directory / ("index.html" if path == "/" else path[1:])
        status, headers, body = request(ORIGIN + path)
        require(status == 200, f"production HTTP {status}: {path}")
        require(body == local.read_bytes(), "production bytes differ: " + path)
        require(mime in headers.get("Content-Type", "").lower(), "wrong production MIME: " + path)
        require(cache in headers.get("Cache-Control", "").lower(), "wrong cache policy: " + path)
    verify_live_public_pages(directory)
    marker = {"X-Tando-Client": "web"}
    status, headers, body = request(ORIGIN + "/api/v1/auth/session", marker, limit=65536)
    require(status == 200 and json.loads(body) == {"session": None}, "Pages session proxy missing")
    cookie = headers.get("Set-Cookie", "")
    require(all(x in cookie for x in ("__Host-tando-session=", "Secure", "HttpOnly", "SameSite=Strict", "Max-Age=0"))
            and "no-store" in headers.get("Cache-Control", ""), "incorrect session cookie or caching")
    status, _, _ = request(ORIGIN + "/api/v1/me", marker, limit=65536)
    require(status == 401, "unauthenticated customer access not rejected")
    status, _, _ = request(ORIGIN + "/api/v1/auth/session", {**marker, "Origin":"https://invalid.example"}, limit=65536)
    require(status == 403, "cross-origin request not rejected")
    status, headers, body = request(ORIGIN + "/api/v1/auth/login", {
        **marker, "Origin":ORIGIN, "Content-Type":"application/json"
    }, b"{}", limit=65536)
    require(status == 400 and "no-store" in headers.get("Cache-Control", "")
            and isinstance(json.loads(body).get("error"), str), "production auth proxy/upstream failed")
    # Actual Pages Functions must authenticate using the bound edge credential
    # and observe the same live Compute revision, not only a historic receipt.
    verify_edge_proof(expected_api_revision(), expected_state)
    print("Production smoke passed:", prefix, "Web Push:", expected_state)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            summary.write("### Customer PWA production smoke passed\n\n")
            summary.write("Build: `" + expected_revision() + "`\n\nAsset base: `" + prefix + "`\n\n")
            summary.write("Web Push: **" + expected_state + "** (configuration proof only).\n\n")
            if expected_state == "paused":
                summary.write("Containment release: push acceptance remains pending.\n")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("package", "project", "smoke"))
    parser.add_argument("--directory", type=Path, default=ROOT / "apps/mobile/build/pwa")
    args = parser.parse_args()
    if args.mode != "package":
        parser.error("Inherited live Pages checks are disabled pending verified FBMN production targets")
    try:
        if args.mode == "package":
            print("Reviewed package verified:", verify_package(args.directory))
        elif args.mode == "project":
            verify_project(os.environ.get("TANDO_API_ORIGIN"))
        else:
            with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
                state = expected_push_state(os.environ, json.load(f))
            # Allow CDN propagation; no redeploy or preview fallback.
            for attempt in range(6):
                try:
                    smoke(args.directory, state)
                    break
                except (RuntimeError, OSError, ValueError):
                    if attempt == 5:
                        raise
                    time.sleep(10)
    except Exception as exc:
        print("Pages check failed:", str(exc) if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
