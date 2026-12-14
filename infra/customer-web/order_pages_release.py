#!/usr/bin/env python3
"""Deploy only the reviewed PWA artifact to the existing FBMN Pages project."""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
import urllib.error
from pathlib import Path

from order_pages_policy import (ACCOUNT, PROJECT, PROJECT_ID, ORIGIN, API_ORIGIN, ROOT,
                                SHA, need, load_authorization, current_main)
from production_check import request, verify_live_api, verify_edge_proof, verify_package, smoke, NoRedirect

EDGE = "FBMN_WEB_PUSH_EDGE_KEY"
CLOUDFLARE_API = "https://api.cloudflare.com/client/v4"
PROVIDER_URL = CLOUDFLARE_API + "/accounts/" + ACCOUNT + "/pages/projects/" + PROJECT
EXPECTED = {"FBMN_API_ORIGIN": API_ORIGIN, "FBMN_WEB_ORIGIN": ORIGIN}
# Compare complete reviewed runtime inputs, not a historical rollout log. A
# frontend-only merge can reuse the running backend; runtime changes must
# first go through the existing independent Order rollout.
RUNTIME_PATHS = ("backend/", "infra/compute/", "config/instance.json", "config/platform.json")

def compatible(source, live, run=subprocess.run):
    need(SHA.fullmatch(source) and SHA.fullmatch(live), "pages_api_revision")
    if source == live:
        return
    for cmd in (["git", "merge-base", "--is-ancestor", live, source],
                ["git", "diff", "--quiet", live, source, "--", *RUNTIME_PATHS]):
        need(run(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                 timeout=30).returncode == 0, "pages_api_incompatible")

def live_backend(source, edge, read=request, compare=compatible):
    need(re.fullmatch(r"[a-f0-9]{64}", edge or ""), "pages_missing_order_edge_key")
    status, headers, body = read(API_ORIGIN + "/healthz", limit=4096)
    rev = headers.get("X-Tando-Revision", "")
    need(status == 200 and SHA.fullmatch(rev)
         and json.loads(body) == {"status": "ok", "service": "tando-api"}, "pages_api_health")
    compare(source, rev)
    status, _, body = read(API_ORIGIN + "/readyz", limit=4096)
    need(status == 200 and json.loads(body).get("status") == "ready", "pages_api_not_ready")
    status, _, body = read(API_ORIGIN + "/api/v1/release-check",
                           {"Origin": ORIGIN, "X-Tando-Client": "web", "X-Tando-Push-Edge": edge},
                           limit=4096)
    need(status == 200 and json.loads(body) == {"revision": rev, "webPush": "ready"},
         "pages_backend_edge_not_ready")
    status, _, body = read(API_ORIGIN + "/api/v1/auth/login",
                           {"Origin": ORIGIN, "X-Tando-Client": "web", "Content-Type": "application/json"},
                           b"{}", limit=65536)
    need(status == 400 and isinstance(json.loads(body).get("error"), str), "pages_auth_origin")
    return rev

def error_codes(raw):
    """Only fixed numeric Cloudflare error codes may enter Actions logs."""
    try:
        errors = json.loads(raw).get("errors")
        if isinstance(errors, list):
            codes = sorted({e["code"] for e in errors[:16] if isinstance(e, dict)
                            and type(e.get("code")) is int and 0 < e["code"] <= 999999})
            if codes:
                return ",".join(map(str, codes))
    except (ValueError, TypeError, AttributeError):
        pass
    return "none"

def cf_request(url, token, method="GET", body=None):
    req = urllib.request.Request(url, method=method,
                                 headers={"Authorization": "Bearer " + token,
                                          "Content-Type": "application/json", "Accept": "application/json",
                                          "User-Agent": "FBMN-release/1.0"},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        response = urllib.request.build_opener(NoRedirect()).open(req, timeout=30)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        raw = response.read(2*1024*1024+1)
        need(len(raw) <= 2*1024*1024, "pages_provider_response")
        return response.status, raw

def credential_diagnostic(token, read=cf_request):
    """A failed project authorization gets a read-only token-status probe.

    Never print token values, response text, account IDs from an untrusted
    response, token IDs, or error messages. No additional permission gate:
    success on the pinned project API is the authoritative deployment check.
    """
    # Support both user and account-owned Cloudflare API tokens; only the
    # token's intended issuer is queried when its public format is known.
    endpoints = [("user", CLOUDFLARE_API + "/user/tokens/verify"),
                 ("account", CLOUDFLARE_API + "/accounts/" + ACCOUNT + "/tokens/verify")]
    if token.startswith("cfut_"):
        endpoints = endpoints[:1]
    elif token.startswith("cfat_"):
        endpoints = endpoints[1:]
    for kind, url in endpoints:
        try:
            status, raw = read(url, token)
            state = "unverified"
            try:
                payload = json.loads(raw)
                result = payload.get("result") or {}
                if status == 200 and payload.get("success") is True and isinstance(result, dict):
                    state = result.get("status")
                    if state not in ("active", "disabled", "expired"):
                        state = "unknown"
            except (ValueError, TypeError, AttributeError):
                pass
            print(f"Cloudflare {kind} token verification: HTTP {status}; status={state}; codes={error_codes(raw)}", flush=True)
        except (OSError, ValueError):
            print(f"Cloudflare {kind} token verification: unavailable", flush=True)

def provider(token, method="GET", body=None, read=cf_request, diagnose=credential_diagnostic):
    need(bool(token), "pages_missing_cloudflare_token")
    need(method in ("GET", "PATCH"), "pages_provider_method")
    status, raw = read(PROVIDER_URL, token, method, body)
    if status != 200:
        print(f"Cloudflare Pages project {method}: HTTP {status}; codes={error_codes(raw)}", flush=True)
        if status in (401, 403):
            diagnose(token)
            raise ValueError("pages_cloudflare_permission")
        raise ValueError("pages_provider_response")
    reply = json.loads(raw)
    need(reply.get("success") is True and isinstance(reply.get("result"), dict), "pages_provider_response")
    print(f"Cloudflare Pages project {method}: HTTP 200", flush=True)
    return reply["result"]

def project_env(project):
    need(project.get("id") == PROJECT_ID and project.get("name") == PROJECT
         and project.get("subdomain") == ORIGIN.removeprefix("https://")
         and project.get("production_branch") == "main" and project.get("source") is None,
         "pages_project_identity")
    production = project.get("deployment_configs", {}).get("production", {})
    env = production.get("env_vars") or {}
    need(production.get("fail_open") is False and set(env) in (set(EXPECTED), set(EXPECTED)|{EDGE})
         and all(env.get(k) == {"type": "plain_text", "value": v} for k,v in EXPECTED.items()),
         "pages_project_bindings")
    need(EDGE not in env or env[EDGE].get("type") == "secret_text", "pages_edge_not_secret")
    return env

def prepare_project(token, edge, live, read=provider, edge_check=verify_edge_proof, recheck=lambda:None):
    before = read(token)
    env = project_env(before)
    if EDGE not in env:
        # Only commission a missing encrypted binding; never overwrite an
        # existing credential or modify preview/production branch settings.
        need(before.get("canonical_deployment") is None, "pages_existing_edge_missing")
        recheck()
        read(token, "PATCH", {"deployment_configs": {"production": {"env_vars": {
            **env, EDGE: {"type": "secret_text", "value": edge}}}}})
        after = read(token)
        new_env = project_env(after)
        need(EDGE in new_env and after.get("deployment_configs", {}).get("preview")
             == before.get("deployment_configs", {}).get("preview"), "pages_edge_readback")
    elif before.get("canonical_deployment") is not None:
        edge_check(live)
    return before

def verify_canonical(project, source):
    project_env(project)
    d = project.get("canonical_deployment") or {}
    trigger = (d.get("deployment_trigger") or {}).get("metadata") or {}
    need(d.get("environment") == "production" and isinstance(d.get("id"), str)
         and trigger.get("branch") == "main" and trigger.get("commit_hash") == source
         and (d.get("latest_stage") or {}).get("status") == "success",
         "pages_canonical_revision")
    return d["id"]

def release(env):
    proof = load_authorization()
    source = proof["sourceSha"]
    temp = Path(env["RUNNER_TEMP"])
    directory = temp / "fbmn-pwa"
    verify_package(directory)
    token = env.get("CLOUDFLARE_API_TOKEN", "").strip()
    need(bool(token), "pages_missing_cloudflare_token")
    need(not any(ch.isspace() for ch in token), "pages_cloudflare_token_format")
    edge = env.get("FBMN_ORDER_WEB_PUSH_EDGE_KEY", "")
    live = live_backend(source, edge)
    prepare_project(token, edge, live, recheck=lambda: current_main(source))
    # Credential checks and dependency installation never happen on PRs.
    # Reauthorize immediately before the only upload operation.
    need(load_authorization() == proof, "pages_policy_changed")
    need(live_backend(source, edge) == live, "pages_api_changed")
    project_env(provider(token))
    cli = temp / "fbmn-pages-cli/node_modules/.bin/wrangler"
    need(cli.is_file(), "pages_cli_missing")
    child = {k: env[k] for k in ("PATH", "HOME", "RUNNER_TEMP", "SYSTEMROOT") if k in env}
    child.update({"CLOUDFLARE_API_TOKEN": token, "CLOUDFLARE_ACCOUNT_ID": ACCOUNT,
                  "WRANGLER_SEND_METRICS": "false", "CI": "true"})
    current_main(source)
    result = subprocess.run([str(cli), "pages", "deploy", str(directory),
                             "--project-name", PROJECT, "--branch", "main",
                             "--commit-hash", source, "--commit-dirty=false"],
                            cwd=ROOT / "infra/customer-web", env=child,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600)
    need(result.returncode == 0, "pages_upload_failed")
    # Do not log raw provider/CLI responses (may contain sensitive metadata).
    print("FBMN Pages upload accepted; verifying canonical production")
    os.environ["FBMN_API_REVISION"] = live
    for attempt in range(8):
        try:
            deployment = verify_canonical(provider(token), source)
            verify_live_api(API_ORIGIN, live)
            smoke(directory)
            current_main(source)
            print(f"FBMN Pages production verified: {ORIGIN}, deployment {deployment}, source {source}, API {live}")
            return
        except (ValueError, RuntimeError, OSError, KeyError):
            if attempt == 7:
                raise
            time.sleep(10)

if __name__ == "__main__":
    try:
        release(os.environ)
    except Exception as exc:
        code = str(exc)
        print("FBMN Pages refused: " + (code if re.fullmatch(r"pages_[a-z_]+", code) else "provider_or_live_verification_failed"),
              file=sys.stderr)
        sys.exit(1)
