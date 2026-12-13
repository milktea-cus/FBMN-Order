"""Exercise the real recovery authorization with the existing protected policy fixture."""
import copy
import sys
import unittest
from pathlib import Path
from test_release_policy import FakeGithub, HEAD

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "infra/compute"))
import resume_order_policy as resume
from release_policy import inventory
from manifest import load_json


class RecoveryGithub(FakeGithub):
    def __init__(self):
        super().__init__(load_json(ROOT / "config/instance.json"),
                         load_json(ROOT / "config/platform.json"))
        self.compared = {"status": "ahead", "merge_base_commit": {"sha": resume.SOURCE},
                         "total_commits": 3, "files": [{"filename": "infra/compute/resume_order_policy.py"}]}

    def __call__(self, path):
        if "/compare/" in path:
            self.calls.append(path)
            assert path == "repos/" + resume.REPO + "/compare/" + resume.SOURCE + "..." + HEAD
            return self.compared
        return super().__call__(path)


class ResumeOrderPolicyTests(unittest.TestCase):
    def setUp(self):
        self.get = RecoveryGithub()
        self.env = {"GITHUB_SHA": HEAD, "GITHUB_ACTOR": "owner", "GITHUB_ACTOR_ID": "301684921",
                    "GITHUB_REPOSITORY": resume.REPO, "GITHUB_REPOSITORY_ID": "1487165614",
                    "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_REF": "refs/heads/main",
                    "GITHUB_RUN_ATTEMPT": "1", "GITHUB_EVENT_NAME": "issue_comment"}
        owner = {"id": 301684921, "type": "User", "login": "owner"}
        self.event = {"action": "created", "repository": {"id": 1487165614, "full_name": resume.REPO,
                      "default_branch": "main"}, "issue": {"number": 2, "state": "open"},
                      "comment": {"user": owner, "body": "/resume fbmn order " + HEAD + " " + resume.VERSION},
                      "sender": copy.deepcopy(owner)}

    def authorize(self):
        return resume.authorize(self.env, self.event, self.get)

    def test_exact_current_target(self):
        self.assertEqual(self.authorize()["version"], resume.VERSION)

    def test_historical_null_origin_with_current_inventory(self):
        self.get.policy["target"]["backend"]["apiOrigin"] = None
        self.assertEqual(self.authorize()["source"], resume.SOURCE)

    def test_historical_null_origin_with_original_inventory(self):
        self.get.policy["target"]["backend"]["apiOrigin"] = None
        self.get.policy["inventory"] = inventory(self.get.policy["target"])
        self.assertEqual(self.authorize()["serviceId"], resume.SERVICE)

    def test_reject_wrong_prisma_inventory(self):
        self.get.policy["inventory"]["prisma"]["serviceId"] = "cps_other"
        with self.assertRaisesRegex(resume.ResumePolicyError, "^protected_inventory$"):
            self.authorize()

    def test_reject_wrong_target_db(self):
        self.get.policy["target"]["backend"]["tursoUrl"] = "libsql://other.turso.io"
        with self.assertRaisesRegex(resume.ResumePolicyError, "^protected_target$"):
            self.authorize()

    def test_reject_wrong_origin(self):
        self.get.policy["inventory"]["prisma"]["origin"] = "https://other.prisma.build"
        with self.assertRaisesRegex(resume.ResumePolicyError, "^protected_inventory$"):
            self.authorize()

    def test_reject_backend_change(self):
        self.get.compared["files"] = [{"filename": "backend/src/server.ts"}]
        with self.assertRaisesRegex(resume.ResumePolicyError, "^source_ancestry$"):
            self.authorize()

    def test_retain_legacy_recovery_through_order_build_tool_relocation(self):
        self.get.compared["files"] = [{"filename": "backend/scripts/first-schema.integration.mjs"},
                                      {"filename": "backend/scripts/pack-order-runtime.sh"}]
        self.assertEqual(self.authorize()["version"], resume.VERSION)
        self.get.compared["files"].append({"filename": "backend/prisma/schema.prisma"})
        with self.assertRaisesRegex(resume.ResumePolicyError, "^source_ancestry$"):
            self.authorize()

    def test_reject_red_main(self):
        self.get.ci = "failure"
        with self.assertRaisesRegex(resume.ResumePolicyError, "^reviewed_main$"):
            self.authorize()

    def test_reject_wrong_command_before_policy_read(self):
        self.event["comment"]["body"] += " extra"
        with self.assertRaisesRegex(resume.ResumePolicyError, "^owner_command$"):
            self.authorize()
        self.assertEqual(self.get.calls, [])
