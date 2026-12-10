import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("fbmn_inventory_trigger", ROOT / "infra/instance/firebase_inventory.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class FirebaseInspectionTriggerTest(unittest.TestCase):
    def test_exact_owner_comment_trigger(self):
        env = {"FBMN_INVENTORY_CHANNEL": "customer", "FBMN_INVENTORY_ENVIRONMENT": "fbmn-customer-play-production",
               "GITHUB_REPOSITORY": "milktea-cus/FBMN-Order", "GITHUB_REPOSITORY_ID": "1487165614",
               "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_ACTOR_ID": "301684921",
               "GITHUB_EVENT_NAME": "issue_comment", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": "a" * 40}
        user = {"id": 301684921, "type": "User"}
        event = {"action": "created", "sender": user, "comment": {"body": "/inspect fbmn firebase " + env["GITHUB_SHA"], "user": user},
                 "repository": {"id": 1487165614, "full_name": env["GITHUB_REPOSITORY"], "default_branch": "main"}}
        self.assertEqual(module.context(env, event), "customer")
        for patch in [{"action": "edited"}, {"sender": {"id": 301684921, "type": "Bot"}},
                      {"comment": {"body": "/inspect fbmn firebase old", "user": user}}]:
            with self.assertRaises(ValueError):
                module.context(env, {**event, **patch})
