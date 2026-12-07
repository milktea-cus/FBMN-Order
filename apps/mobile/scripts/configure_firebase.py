#!/usr/bin/env python3
"""Generate one public Firebase client configuration from an exact trusted identity."""
import json
import os
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
CHANNELS = {"admin", "customer"}


def resources(raw, channel, *, expected_project, expected_package, expected_app_id):
    try:
        if channel not in CHANNELS or not isinstance(expected_project, str) or not re.fullmatch(
                r"[a-z][a-z0-9-]{1,62}", expected_project) or "tando" in expected_project:
            raise ValueError()
        if not isinstance(expected_package, str) or not re.fullmatch(
                r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){2,}", expected_package):
            raise ValueError()
        if expected_package.startswith("vn.tando.") or (
                channel == "customer" and expected_package != "vn.fbmn.order") or (
                channel == "admin" and expected_package in {"vn.fbmn.order", "vn.fbmn.control"}):
            raise ValueError()
        data = json.loads(raw)
        project = data["project_info"]
        sender = project["project_number"]
        if project["project_id"] != expected_project or not isinstance(sender, str) or not re.fullmatch(
                r"[0-9]{5,20}", sender):
            raise ValueError()
        clients = [c for c in data["client"]
                   if c["client_info"]["android_client_info"]["package_name"] == expected_package]
        if len(clients) != 1:
            raise ValueError()
        client = clients[0]
        app_id = client["client_info"]["mobilesdk_app_id"]
        api_key = client["api_key"][0]["current_key"]
        if app_id != expected_app_id or not re.fullmatch(r"1:" + sender + r":android:[0-9a-f]{8,64}", app_id):
            raise ValueError()
        if not re.fullmatch(r"AIza[A-Za-z0-9_-]{20,60}", api_key):
            raise ValueError()
        return {"google_app_id": app_id, "gcm_defaultSenderId": sender,
                "google_api_key": api_key, "project_id": expected_project}
    except (ValueError, KeyError, TypeError, IndexError):
        raise RuntimeError("Firebase config must match the independently verified project, Android package and app ID") from None


def write_config(raw, channel, root=ROOT, *, expected_project, expected_package, expected_app_id):
    values = resources(raw, channel, expected_project=expected_project,
                       expected_package=expected_package, expected_app_id=expected_app_id)
    target = root / "android" / "app" / "src" / channel / "res" / "values" / "tando_firebase.xml"
    target.parent.mkdir(parents=True, exist_ok=True)
    xml = ET.Element("resources")
    for name, value in values.items():
        ET.SubElement(xml, "string", {"name": name, "translatable": "false"}).text = value
    ET.ElementTree(xml).write(target, encoding="utf-8", xml_declaration=True)


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2 or sys.argv[1] not in CHANNELS:
            raise RuntimeError("Select admin or customer Firebase client")
        write_config(os.environ.get("FBMN_FIREBASE_ANDROID_CONFIG", ""), sys.argv[1],
                     expected_project=os.environ.get("FBMN_FIREBASE_PROJECT_ID"),
                     expected_package=os.environ.get("FBMN_ANDROID_APPLICATION_ID"),
                     expected_app_id=os.environ.get("FBMN_FIREBASE_APP_ID"))
        print("Firebase Android client identity verified for " + sys.argv[1])
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
