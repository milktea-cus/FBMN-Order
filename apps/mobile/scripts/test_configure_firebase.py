import copy
import json
import tempfile
import unittest
from pathlib import Path
import xml.etree.ElementTree as ET
import configure_firebase as config


def fixture(project, package, suffix):
    sender = "123456789"
    return {"project_info": {"project_id": project, "project_number": sender}, "client": [
        {"client_info": {"mobilesdk_app_id": "1:" + sender + ":android:" + suffix * 16,
                         "android_client_info": {"package_name": package}},
         "api_key": [{"current_key": "AIza" + suffix * 35}]}
    ]}


def policy(project, package, suffix):
    return {"expected_project": project, "expected_package": package,
            "expected_app_id": "1:123456789:android:" + suffix * 16}


class FirebaseConfigTest(unittest.TestCase):
    def test_separate_admin_and_shared_customer_projects(self):
        with tempfile.TemporaryDirectory() as path:
            for name, project, package, suffix in (
                    ("admin", "fbmn-admin-a", "vn.fbmn.sales", "a"),
                    ("customer", "fbmn-customer-shared", "vn.fbmn.order", "b")):
                config.write_config(json.dumps(fixture(project, package, suffix)), name, Path(path),
                                    **policy(project, package, suffix))
                target = Path(path) / "android" / "app" / "src" / name / "res" / "values" / "tando_firebase.xml"
                values = {x.get("name"): x.text for x in ET.parse(target).getroot()}
                self.assertEqual(values["google_app_id"], "1:123456789:android:" + suffix * 16)
                self.assertEqual(values["project_id"], project)

    def test_missing_wrong_duplicate_or_legacy_client_rejected(self):
        p = policy("fbmn-admin-a", "vn.fbmn.sales", "a")
        data = fixture("fbmn-admin-a", "vn.fbmn.sales", "a")
        duplicate = copy.deepcopy(data)
        duplicate["client"] *= 2
        for bad in ("", json.dumps({"project_info": {}}), json.dumps(duplicate),
                    json.dumps(fixture("fbmn-admin-b", "vn.fbmn.sales", "a")),
                    json.dumps(fixture("fbmn-admin-a", "vn.fbmn.sales.b", "a")),
                    json.dumps(fixture("fbmn-admin-a", "vn.fbmn.sales", "b"))):
            with self.assertRaises(RuntimeError):
                config.resources(bad, "admin", **p)
        with self.assertRaises(RuntimeError):
            config.resources(json.dumps(fixture("tando-9835a", "vn.tando.sales", "a")),
                             "admin", **policy("tando-9835a", "vn.tando.sales", "a"))
        with self.assertRaises(RuntimeError):
            config.resources(json.dumps(data), "customer", **p)
