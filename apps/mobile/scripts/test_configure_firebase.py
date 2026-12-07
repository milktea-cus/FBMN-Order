import json
import tempfile
import unittest
from pathlib import Path
import xml.etree.ElementTree as ET
import configure_firebase as config

def fixture():
    sender="123456789"
    return {"project_info":{"project_id":config.PROJECT,"project_number":sender},"client":[
        {"client_info":{"mobilesdk_app_id":"1:"+sender+":android:"+suffix*16,
                        "android_client_info":{"package_name":package}},
         "api_key":[{"current_key":"AIza"+suffix*35}]}
        for package,suffix in [("vn.tando.sales","a"),("vn.tando.order","b")]
    ]}

class FirebaseConfigTest(unittest.TestCase):
    def test_exact_flavor_resource(self):
        with tempfile.TemporaryDirectory() as path:
            for name,suffix in [("admin","a"),("customer","b")]:
                config.write_config(json.dumps(fixture()),name,Path(path))
                target=Path(path)/"android"/"app"/"src"/name/"res"/"values"/"tando_firebase.xml"
                values={x.get("name"):x.text for x in ET.parse(target).getroot()}
                self.assertEqual(values["google_app_id"],"1:123456789:android:"+suffix*16)
                self.assertEqual(values["project_id"],config.PROJECT)
    def test_missing_or_wrong_client_rejected(self):
        for bad in ("",json.dumps({"project_info":{}}),json.dumps({**fixture(),"client":fixture()["client"][:1]})):
            with self.assertRaises(RuntimeError):
                config.resources(bad,"admin")
        data=fixture()
        data["project_info"]["project_id"]="wrong"
        with self.assertRaises(RuntimeError):
            config.resources(json.dumps(data),"customer")
