#!/usr/bin/env python3
"""Package the actual Flutter Customer web build; never deploy from here."""
import argparse
import hashlib
import json
import mimetypes
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
MAX_FILE = 25 * 1024 * 1024
MAX_TOTAL = 96 * 1024 * 1024
MAX_FILES = 512
# Stable, public legal documents: never serve these from an old offline cache.
PUBLIC_FILES = {"/privacy": ("privacy.html", "text/html"),
                "/delete-account": ("delete-account.html", "text/html"),
                "/privacy.css": ("privacy.css", "text/css")}
REQUIRED = {
    "index.html", "flutter_bootstrap.js", "main.dart.js", "tando_auth.js",
    "tando_offline.js", "tando_capabilities.js", "tando_pwa.js", "tando_pwa.css", "manifest.webmanifest",
}
TYPES = {".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm",
         ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".webmanifest": "application/manifest+json", ".json": "application/json",
         ".bin": "application/octet-stream", ".png": "image/png"}

def sha(data):
    return hashlib.sha256(data).hexdigest()

def package(source, output, logo):
    source, output, logo = source.resolve(), output.resolve(), logo.resolve()
    if source == output or source in output.parents or output in source.parents:
        raise ValueError("output must be separate from raw Flutter build")
    if output.exists():
        raise ValueError("use an empty output path")
    files = {}
    for p in sorted(source.rglob("*")):
        if not p.is_file():
            continue
        name = p.relative_to(source).as_posix()
        if not (name in REQUIRED or name == "flutter.js"
                or re.fullmatch(r"main\.dart\.js_\d+\.part\.js", name)
                or name.startswith(("assets/", "canvaskit/"))):
            continue
        if p.is_symlink() or not re.fullmatch(r"[A-Za-z0-9_./-]+", name):
            raise ValueError("invalid static asset path")
        if not 0 < p.stat().st_size <= MAX_FILE:
            # Flutter may emit an empty NOTICES file for a build; retain it
            # only if nonempty (the production app's notices are nonempty).
            if name == "assets/NOTICES" and p.stat().st_size == 0:
                continue
            raise ValueError("invalid static asset size: " + name)
        files[name] = p.read_bytes()
    if not REQUIRED.issubset(files) or "canvaskit/canvaskit.wasm" not in files:
        raise ValueError("incomplete self-hosted Customer build")
    routes = json.loads((source / "_routes.json").read_text(encoding="utf-8"))
    if routes != {"version": 1, "include": ["/api/v1", "/api/v1/*"], "exclude": []}:
        raise ValueError("unexpected proxy routing")
    output.mkdir(parents=True)
    try:
        icons = output / "_icons"
        icons.mkdir()
        for name, size, inner in [
            ("icon-192.png", 192, 192), ("icon-512.png", 512, 512),
            ("maskable-512.png", 512, 320), ("apple-touch.png", 180, 180)
        ]:
            target = icons / name
            # Use the existing customer launcher artwork, not the Admin icon.
            subprocess.run(["convert", str(logo), "-resize", f"{inner}x{inner}",
                            "-background", "white", "-alpha", "remove", "-alpha", "off",
                            "-gravity", "center", "-extent", f"{size}x{size}",
                            "-strip", "PNG24:" + str(target)], check=True)
            files["icons/" + name] = target.read_bytes()
        shutil.rmtree(icons)
        template = (HERE / "tando-sw.js").read_text(encoding="utf-8")
        fingerprints = [(name, sha(data)) for name, data in sorted(files.items())]
        version = sha(json.dumps([fingerprints, sha(template.encode()), sha(Path(__file__).read_bytes())],
                                 separators=(",", ":")).encode())
        prefix = "/_tando/" + version + "/"
        html = files.pop("index.html").decode()
        marker = '<meta name="tando-asset-base" content="./">'
        if html.count(marker) != 1 or '<base href="/">' not in html:
            raise ValueError("expected root Flutter base and asset marker")
        html = html.replace(marker, '<meta name="tando-asset-base" content="' + prefix + '">')
        # Keep the root base for routing and proxy requests. Version every
        # shell reference; Flutter's loader receives the same version prefix.
        for name in ("manifest.webmanifest", "icons/apple-touch.png", "icons/icon-192.png",
                     "tando_pwa.css", "tando_offline.js", "tando_auth.js",
                     "tando_capabilities.js", "tando_pwa.js", "flutter_bootstrap.js"):
            html = html.replace('href="' + name + '"', 'href="' + prefix + name + '"')
            html = html.replace('src="' + name + '"', 'src="' + prefix + name + '"')
        entries = {"/": html.encode(), **{prefix + quote(k, safe="/-._~"): v for k, v in files.items()}}
        if len(entries) > MAX_FILES or sum(map(len, entries.values())) > MAX_TOTAL or any(
                len(data) > MAX_FILE for data in entries.values()):
            raise ValueError("PWA static budget exceeded")
        receipt = []
        for path, data in sorted(entries.items()):
            target = output / ("index.html" if path == "/" else path.lstrip("/"))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            suffix = ".html" if path == "/" else target.suffix
            receipt.append([path, {"size": len(data), "sha256": sha(data),
                                   "type": TYPES.get(suffix, mimetypes.guess_type(target.name)[0]
                                                     or "application/octet-stream")}])
        worker = template.replace("__TANDO_VERSION__", version).replace(
            "__TANDO_PRECACHE__", json.dumps(receipt, separators=(",", ":")))
        # Copy only explicitly reviewed public files; they are not part of
        # the service worker's versioned asset map or authenticated API.
        for name, _ in PUBLIC_FILES.values():
            data = (HERE / "public" / name).read_bytes()
            if not 0 < len(data) <= 64 * 1024:
                raise ValueError("invalid public legal resource: " + name)
            (output / name).write_bytes(data)
        (output / "tando-sw.js").write_text(worker, encoding="utf-8")
        (output / "_routes.json").write_text(json.dumps(routes) + "\n", encoding="utf-8")
        (output / "_headers").write_text(
            "/\n  Cache-Control: no-cache\n/index.html\n  Cache-Control: no-cache\n"
            "/tando-sw.js\n  Cache-Control: no-cache\n"
            "/privacy\n  Cache-Control: no-store\n"
            "/delete-account\n  Cache-Control: no-store\n"
            "/privacy.html\n  Cache-Control: no-store\n"
            "/delete-account.html\n  Cache-Control: no-store\n"
            "/privacy.css\n  Cache-Control: no-store\n"
            "/_tando/*\n  Cache-Control: public, max-age=31536000, immutable\n",
            encoding="utf-8")
        print(f"PWA {version}: {len(entries)} assets, {sum(map(len, entries.values()))} bytes")
        return version
    except BaseException:
        shutil.rmtree(output)
        raise

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--logo", type=Path, required=True)
    args = parser.parse_args()
    package(args.source, args.output, args.logo)
