#!/usr/bin/env python3
"""Generate only public Firebase Android resources for the selected release flavor."""
import json
import os
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

PROJECT = "tando-9835a"
PACKAGES = {"admin": "vn.tando.sales", "customer": "vn.tando.order"}
ROOT = Path(__file__).resolve().parents[1]

def resources(raw, channel):
    try:
        data = json.loads(raw)
        project = data["project_info"]
        sender = project["project_number"]
        if project["project_id"] != PROJECT or not isinstance(sender,str) or not re.fullmatch(r"[0-9]{5,20}",sender):
            raise ValueError()
        # Verify both existing app identities before either channel is published.
        matches = {}
        for name, package in PACKAGES.items():
            clients = [c for c in data["client"] if c["client_info"]["android_client_info"]["package_name"] == package]
            if len(clients) != 1:
                raise ValueError()
            client = clients[0]
            app_id = client["client_info"]["mobilesdk_app_id"]
            api_key = client["api_key"][0]["current_key"]
            if not re.fullmatch(r"1:" + sender + r":android:[0-9a-f]{8,64}",app_id):
                raise ValueError()
            if not re.fullmatch(r"AIza[A-Za-z0-9_-]{20,60}",api_key):
                raise ValueError()
            matches[name] = {"google_app_id":app_id,"gcm_defaultSenderId":sender,"google_api_key":api_key,"project_id":PROJECT}
        return matches[channel]
    except (ValueError,KeyError,TypeError,IndexError):
        raise RuntimeError("TANDO_FIREBASE_ANDROID_CONFIG must contain both exact Android clients from tando-9835a") from None

def write_config(raw, channel, root=ROOT):
    values=resources(raw,channel)
    target=root / "android" / "app" / "src" / channel / "res" / "values" / "tando_firebase.xml"
    target.parent.mkdir(parents=True,exist_ok=True)
    xml=ET.Element("resources")
    for name,value in values.items():
        ET.SubElement(xml,"string",{"name":name,"translatable":"false"}).text=value
    ET.ElementTree(xml).write(target,encoding="utf-8",xml_declaration=True)

if __name__=="__main__":
    try:
        if len(sys.argv)!=2 or sys.argv[1] not in PACKAGES:
            raise RuntimeError("Select admin or customer Firebase client")
        write_config(os.environ.get("TANDO_FIREBASE_ANDROID_CONFIG",""),sys.argv[1])
        print("Firebase Android client identity verified for " + sys.argv[1])
    except RuntimeError as error:
        print(str(error),file=sys.stderr)
        sys.exit(1)
