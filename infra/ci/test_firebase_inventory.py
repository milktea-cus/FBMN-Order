import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import Mock
from contextlib import redirect_stdout
from io import StringIO

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("firebase_inventory", ROOT / "infra/instance/firebase_inventory.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def config(channel="customer", project="fbmn-order"):
    return {"project_info": {"project_id": project, "project_number": "1234567890"}, "client": [{
        "client_info": {"mobilesdk_app_id": "1:1234567890:android:abcdef1234567890",
                        "android_client_info": {"package_name": module.CHANNELS[channel][0]}},
        "api_key": [{"current_key": "AIza" + "x" * 35}]}]}


class FirebaseInventoryTest(unittest.TestCase):
    def test_metadata_not_credentials_or_release_authority(self):
        raw = json.dumps(config())
        result = module.inspect_config(raw, "customer")
        self.assertEqual(result["androidPackage"], "vn.fbmn.order")
        self.assertEqual(result["firebaseProjectId"], "fbmn-order")
        self.assertFalse(result["providerVerified"])
        self.assertFalse(result["productionAuthorized"])
        self.assertNotIn("AIza", json.dumps(result))
        self.assertEqual(module.inspect_config(json.dumps(config("admin", "fbmn-sales")), "admin")["androidPackage"], "vn.fbmn.sales")

    def test_reject_wrong_package_private_key_duplicate_and_legacy(self):
        for raw, channel in [(json.dumps(config()), "admin"), ("", "customer"), (" " * 65537, "customer"),
                (json.dumps({**config(), "private_key": "PRIVATE-CANARY"}), "customer"),
                (json.dumps(config(project="tan-do-fixture")), "customer"),
                ('{"project_info":{},"project_info":{}}', "customer")]:
            with self.assertRaises(ValueError) as error:
                module.inspect_config(raw, channel)
            self.assertNotIn("PRIVATE-CANARY", str(error.exception))
        duplicate = config()
        duplicate["client"] *= 2
        with self.assertRaises(ValueError):
            module.inspect_config(json.dumps(duplicate), "customer")

    def test_guard_canonical_owner_main_environment(self):
        env = {"FBMN_INVENTORY_CHANNEL": "customer", "FBMN_INVENTORY_ENVIRONMENT": "fbmn-customer-play-production",
               "GITHUB_REPOSITORY": "milktea-cus/FBMN-Order", "GITHUB_REPOSITORY_ID": "1487165614",
               "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_ACTOR_ID": "301684921",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": "a" * 40}
        self.assertEqual(module.context(env), "customer")
        for key, value in {"GITHUB_REPOSITORY": "other/repo", "GITHUB_REPOSITORY_ID": "1", "GITHUB_ACTOR_ID": "2",
                           "GITHUB_EVENT_NAME": "pull_request", "GITHUB_REF": "refs/heads/other", "GITHUB_SHA": "bad",
                           "FBMN_INVENTORY_ENVIRONMENT": "fbmn-instance-production"}.items():
            with self.assertRaises(ValueError):
                module.context({**env, key: value})

    def test_exact_environment_read_does_not_follow_or_log_raw_response(self):
        response = Mock()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.status = 200
        response.read.return_value = json.dumps({"name": "FBMN_FIREBASE_ANDROID_CONFIG", "value": json.dumps(config())}).encode()
        opener = Mock()
        opener.open.return_value = response
        raw = module.read_config("fbmn-customer-play-production", "private-read-token", opener)
        self.assertEqual(json.loads(raw), config())
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.github.com/repos/milktea-cus/FBMN-Order/environments/fbmn-customer-play-production/variables/FBMN_FIREBASE_ANDROID_CONFIG")
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(request.get_header("Authorization"), "Bearer private-read-token")
        self.assertIsNone(module.NoRedirect().redirect_request(None, None, 302, "", {}, "https://evil.example.com"))
        response.read.return_value = b'x' * 131073
        with self.assertRaises(ValueError):
            module.read_config("fbmn-customer-play-production", "private-read-token", opener)
        with self.assertRaises(ValueError):
            module.read_config("other", "private-read-token", opener)

    def test_main_reads_two_existing_environments_without_exposing_client_keys(self):
        env = {"GITHUB_REPOSITORY": "milktea-cus/FBMN-Order", "GITHUB_REPOSITORY_ID": "1487165614",
               "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_ACTOR_ID": "301684921",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": "a" * 40,
               "FBMN_POLICY_READ_TOKEN": "private-read-token"}
        calls = []
        def read(environment, token):
            calls.append((environment, token))
            channel = "customer" if environment == "fbmn-customer-play-production" else "admin"
            return json.dumps(config(channel, "fbmn-order" if channel == "customer" else "fbmn-sales"))
        output = StringIO()
        with redirect_stdout(output):
            module.main(env, read)
        self.assertEqual(len(calls), 2)
        self.assertNotIn("private-read-token", output.getvalue())
        self.assertNotIn("AIza", output.getvalue())
        self.assertEqual(len(json.loads(output.getvalue())["clients"]), 2)
