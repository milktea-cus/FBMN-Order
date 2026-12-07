#!/usr/bin/env python3
"""Validate Play bundle identity, manifest, packaging and native page alignment."""
import os
import pathlib
import re
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

ANDROID = "{http://schemas.android.com/apk/res/android}"
ROOT = pathlib.Path(__file__).resolve().parents[1]

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def verify_elf(data):
    require(len(data) >= 64 and data[:4] == b"\x7fELF" and data[5] == 1, "Invalid native library")
    # Play's 16 KiB compatibility applies to the 64-bit ABIs.
    require(data[4] == 2, "Expected 64-bit ELF")
    offset = struct.unpack_from("<Q", data, 32)[0]
    size, count = struct.unpack_from("<HH", data, 54)
    require(size >= 56 and count > 0 and offset + size * count <= len(data), "Invalid ELF program headers")
    loads = []
    for i in range(count):
        kind, = struct.unpack_from("<I", data, offset + i * size)
        if kind == 1:
            loads.append(struct.unpack_from("<Q", data, offset + i * size + 48)[0])
    require(loads and all(v >= 16384 for v in loads), "Native library requires 16 KiB alignment")

def verify_bundle(path, name, code):
    require(path.is_file() and path.stat().st_size > 0, "Missing Play bundle")
    tool = os.environ["TANDO_BUNDLETOOL"]
    cmd = ["java", "-jar", tool]
    subprocess.run(cmd + ["validate", "--bundle=" + str(path)], check=True)
    raw = subprocess.check_output(cmd + ["dump", "manifest", "--bundle=" + str(path), "--module=base"])
    root = ET.fromstring(raw)
    require(root.get("package") == "vn.tando.order", "Play package mismatch")
    require(root.get(ANDROID+"versionCode") == str(code) and root.get(ANDROID+"versionName") == name,
            "Play version mismatch")
    sdk = root.find("uses-sdk")
    require(sdk is not None and int(sdk.get(ANDROID+"targetSdkVersion", "0")) >= 36 and
            int(sdk.get(ANDROID+"minSdkVersion", "0")) >= 23, "Play SDK requirement mismatch")
    require(not any(node.get(ANDROID+"name") == "android.permission.REQUEST_INSTALL_PACKAGES"
                    for node in root if node.tag.startswith("uses-permission")), "Play install permission present")
    app = root.find("application")
    require(app is not None and app.get(ANDROID+"debuggable") != "true", "Debug Play bundle rejected")
    require(not any(".updates" in (node.get(ANDROID+"authorities") or "") for node in app.findall("provider")),
            "Play APK update provider present")
    with zipfile.ZipFile(path) as bundle:
        libraries = [n for n in bundle.namelist() if re.fullmatch(r"base/lib/(arm64-v8a|x86_64)/[^/]+\.so", n)]
        require(any(n.startswith("base/lib/arm64-v8a/") for n in libraries), "ARM64 libraries missing")
        for library in libraries:
            verify_elf(bundle.read(library))
    print("Play bundle verified: vn.tando.order; version " + name + "+" + str(code))

def main():
    require(len(sys.argv) == 2, "Provide one bundle path")
    match = re.search(r"(?m)^version:\s*([^+\s]+)\+([0-9]+)\s*$", (ROOT/"pubspec.yaml").read_text())
    require(match is not None, "Invalid version")
    name, code = match.group(1), int(match.group(2))
    require(code % 2 == 0 and 0 < code < 2100000000, "Use even direct version code")
    verify_bundle(pathlib.Path(sys.argv[1]).resolve(), name, code+1)

if __name__ == "__main__":
    main()
