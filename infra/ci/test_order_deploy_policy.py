import copy
import sys
import unittest
from pathlib import Path
from test_release_policy import FakeGithub, HEAD

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "infra/compute"))
import order_deploy_policy as deploy
from manifest import load_json
from release_policy import inventory

class OrderDeployPolicyTests(unittest.TestCase):
    def setUp(self):
        self.get = FakeGithub(load_json(ROOT / "config/instance.json"), load_json(ROOT / "config/platform.json"))
        self.env = {"GITHUB_SHA": HEAD, "GITHUB_ACTOR": "owner", "GITHUB_ACTOR_ID": "301684921",
                    "GITHUB_REPOSITORY": deploy.REPO, "GITHUB_REPOSITORY_ID": "1487165614",
                    "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_REF": "refs/heads/main",
                    "GITHUB_RUN_ATTEMPT": "1", "GITHUB_EVENT_NAME": "issue_comment", "GITHUB_RUN_ID": "123"}
        owner = {"id": 301684921, "type": "User", "login": "owner"}
        self.event = {"action": "created", "repository": {"id": 1487165614, "full_name": deploy.REPO,
                      "default_branch": "main"}, "issue": {"number": 2, "state": "open"},
                      "comment": {"user": owner, "body": "/deploy fbmn order " + HEAD},
                      "sender": copy.deepcopy(owner)}

    def auth(self):
        return deploy.authorize(self.env, self.event, self.get)

    def test_owner_deploy_or_readonly_check(self):
        self.assertEqual(self.auth()["mode"], "deploy")
        self.event["comment"]["body"] = "/check fbmn order " + HEAD
        self.assertEqual(self.auth()["mode"], "check")

    def test_original_commissioning_policy(self):
        t = self.get.policy["target"]
        for group, fields in {"backend": ["apiOrigin"], "cloudflare": ["imageWorker", "imageOrigin", "releaseWorker", "releaseOrigin"],
                              "admin": ["signerSha256"], "connector": ["origin"]}.items():
            for field in fields:
                t[group][field] = None
        self.assertEqual(self.auth()["mode"], "deploy")
        self.get.policy["inventory"] = inventory(t)
        self.assertEqual(self.auth()["mode"], "deploy")

    def test_wrong_database_and_red_ci(self):
        self.get.policy["inventory"]["turso"]["url"] = "libsql://different.turso.io"
        with self.assertRaises(ValueError):
            self.auth()
        self.get.policy["inventory"] = inventory(self.get.policy["target"])
        self.get.ci = "failure"
        with self.assertRaises(ValueError):
            self.auth()

    def test_owner_guard_before_protected_read(self):
        self.event["comment"]["body"] += " extra"
        with self.assertRaisesRegex(ValueError, "owner_command"):
            self.auth()
        self.assertEqual(self.get.calls, [])
        self.event["comment"]["body"] = "/deploy fbmn order " + HEAD
        self.env["GITHUB_RUN_ATTEMPT"] = "2"
        with self.assertRaisesRegex(ValueError, "owner_context"):
            self.auth()
        self.assertEqual(self.get.calls, [])
