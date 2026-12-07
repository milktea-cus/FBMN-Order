import copy
import json
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch
import check_release_approval as approval
from check_release_approval import protection, verify_actor

ENV = {"id":123,"name":"apk-production",
       "protection_rules":[],
       "deployment_branch_policy":{"custom_branch_policies":True,"protected_branches":False}}
POLICIES = {"total_count":1,"branch_policies":[{"id":456,"node_id":"policy-node","name":"main"}]}

class ApprovalTests(unittest.TestCase):
    def test_only_gated_production_jobs_enter_release_queue(self):
        workflow = (pathlib.Path(__file__).resolve().parents[3] /
                    ".github/workflows/apk-release.yml").read_text(encoding="utf-8")
        self.assertNotIn("\nconcurrency:", workflow)
        self.assertEqual(workflow.count("'tando-api-production'"), 1)
        self.assertIn("\n  production:\n    needs: gate\n", workflow)
        self.assertIn("\n    concurrency:\n      group: ${{ github.event_name == 'workflow_dispatch' && inputs.operation == 'verify' && 'tando-apk-verify' || 'tando-api-production' }}\n      queue: max\n      cancel-in-progress: false\n",
                      workflow.split("\n  production:\n", 1)[1])

    def test_disabled_operation_cannot_enter_production_queue(self):
        workflow = (pathlib.Path(__file__).resolve().parents[3] /
                    ".github/workflows/apk-release.yml").read_text(encoding="utf-8")
        gate = workflow.split("\n  production:\n", 1)[0]
        self.assertIn("deployment: false", gate)
        self.assertNotIn("id-token: write", gate)
        self.assertIn("BOOTSTRAP_ENABLED: ${{ vars.TANDO_APK_BOOTSTRAP_ENABLED }}", gate)
        self.assertIn("PUBLISH_ENABLED: ${{ vars.TANDO_APK_PUBLISH_ENABLED }}", gate)
        for operation in ("bootstrap", "publish"):
            for boot, publish in (("false", "false"), ("true", "true"), ("", "")):
                with self.subTest(operation=operation, boot=boot, publish=publish), self.assertRaises(RuntimeError):
                    approval.verify_operation_enabled({"OPERATION": operation,
                        "BOOTSTRAP_ENABLED": boot, "PUBLISH_ENABLED": publish})
        with self.assertRaises(RuntimeError):
            approval.verify_operation_enabled({"OPERATION": "bootstrap",
                "BOOTSTRAP_ENABLED": "false", "PUBLISH_ENABLED": "true"})
        for operation, boot, publish in (("bootstrap", "true", "false"),
                                         ("publish", "false", "true"), ("verify", "", "")):
            approval.verify_operation_enabled({"OPERATION": operation,
                "BOOTSTRAP_ENABLED": boot, "PUBLISH_ENABLED": publish})

    def test_dispatch_parameters_checked_before_queue(self):
        workflow = (pathlib.Path(__file__).resolve().parents[3] /
                    ".github/workflows/apk-release.yml").read_text(encoding="utf-8")
        gate = workflow.split("\n  production:\n", 1)[0]
        for key, field in (("CHANNEL", "channel"), ("CONFIRM", "confirm"),
                           ("DISTRIBUTION", "distribution"),
                           ("MIN_SUPPORTED_VERSION_CODE", "min_supported_version_code"),
                           ("RELEASE_NOTES", "notes")):
            self.assertIn(key + ": ${{ inputs." + field + " }}", gate)
        for operation in ("verify", "bootstrap", "publish"):
            for channel in ("admin", "customer"):
                env = {"OPERATION": operation, "CHANNEL": channel,
                       "CONFIRM": operation.upper() + "-" + channel,
                       "DISTRIBUTION": "r2", "MIN_SUPPORTED_VERSION_CODE": "1", "RELEASE_NOTES": "Update"}
                with patch("apk_release.version", return_value=("1.0.0", 10)):
                    approval.verify_dispatch_inputs(env)
                    for change in ({"CONFIRM": ""}, {"CONFIRM": "PUBLISH-other"},
                                   {"CHANNEL": "other"}, {"OPERATION": "other"}):
                        with self.subTest(operation=operation, channel=channel, change=change), self.assertRaises(RuntimeError):
                            approval.verify_dispatch_inputs({**env, **change})
                    if operation == "publish" and channel == "customer":
                        approval.verify_dispatch_inputs({**env, "DISTRIBUTION": "play"})
                    else:
                        with self.assertRaises(RuntimeError):
                            approval.verify_dispatch_inputs({**env, "DISTRIBUTION": "play"})
                    if operation == "publish":
                        for change in ({"MIN_SUPPORTED_VERSION_CODE": "0"},
                                       {"MIN_SUPPORTED_VERSION_CODE": "11"},
                                       {"MIN_SUPPORTED_VERSION_CODE": "invalid"},
                                       {"RELEASE_NOTES": ""}, {"RELEASE_NOTES": "x" * 2001}):
                            with self.subTest(change=change), self.assertRaises(RuntimeError):
                                approval.verify_dispatch_inputs({**env, **change})

    def test_production_rechecks_ci_and_rollout_after_queue(self):
        workflow = (pathlib.Path(__file__).resolve().parents[3] /
                    ".github/workflows/apk-release.yml").read_text(encoding="utf-8")
        production = workflow.split("\n  production:\n", 1)[1]
        publish = production.index("run: python3 apps/mobile/scripts/apk_release.py")
        for check in ("gate.verify_main_ci", "gate.verify_compatible_api"):
            self.assertLess(production.index(check), publish)
        self.assertIn("if: github.event_name == 'issue_comment' || inputs.operation == 'publish'",
                      production.split("name: Recheck compatible live API", 1)[1].split("      - uses:", 1)[0])

    def test_main_without_required_reviewers(self):
        self.assertEqual(protection(ENV, POLICIES),123)
        explicit = copy.deepcopy(POLICIES)
        explicit["branch_policies"][0]["type"] = "branch"
        self.assertEqual(protection(ENV, explicit),123)

    def test_wrong_branch_policy(self):
        for change in ("all_branches", "tag", "other", "wildcard", "bad_shape"):
            env, policies = copy.deepcopy(ENV), copy.deepcopy(POLICIES)
            if change == "all_branches":
                env["deployment_branch_policy"]=None
            elif change == "tag":
                policies["branch_policies"][0]["type"]="tag"
            elif change == "wildcard":
                policies["branch_policies"][0]["name"]="*"
            elif change == "bad_shape":
                del policies["branch_policies"][0]["id"]
            elif change == "other":
                policies["total_count"]=2
                policies["branch_policies"].append({"name":"feature/*","type":"branch"})
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                protection(env,policies)

    def test_writer_and_admin_only(self):
        for permission in ("write", "admin"):
            verify_actor("42", {"permission":permission,"user":{"id":42,"type":"User"}})
        for permission in ("read", "none", "triage", None):
            with self.assertRaises(RuntimeError):
                verify_actor("42", {"permission":permission,"user":{"id":42,"type":"User"}})
        for user in ({"id":43,"type":"User"},{"id":42,"type":"Bot"},{},None):
            with self.assertRaises(RuntimeError):
                verify_actor("42", {"permission":"write","user":user})
        with self.assertRaises(RuntimeError):
            verify_actor("", {"permission":"admin","user":{"id":42,"type":"User"}})


class OwnerIssueCommandTests(unittest.TestCase):
    def test_exact_owner_issue_command_and_reject_wrong_context(self):
        sha = "a" * 40
        owner = {"login": "doduytan750-arch", "id": 362975011, "type": "User"}
        event = {"action": "created", "repository": {"id": 1477542537,
                    "full_name": approval.REPO, "default_branch": "main"},
                 "issue": {"number": 1, "state": "open"},
                 "comment": {"body": "/apk publish customer " + sha, "user": owner},
                 "sender": owner}
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / "event.json"
            env = {"GITHUB_REPOSITORY": approval.REPO,
                   "GITHUB_REPOSITORY_ID": "1477542537",
                   "GITHUB_REF": "refs/heads/main", "GITHUB_EVENT_NAME": "issue_comment",
                   "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": sha,
                   "GITHUB_ACTOR": owner["login"], "GITHUB_ACTOR_ID": str(owner["id"]),
                   "GITHUB_EVENT_PATH": str(path)}
            path.write_text(json.dumps(event))
            with patch.dict(os.environ, env, clear=True):
                self.assertEqual(approval.require_issue_command(), (sha, owner["login"], str(owner["id"])))
                with patch.object(approval, "api", return_value={
                    "permission": "admin", "user": owner}):
                    approval.require_current_actor()
                for key, value in (("GITHUB_ACTOR_ID", "42"), ("GITHUB_RUN_ATTEMPT", "2"),
                                   ("GITHUB_SHA", "b"*40), ("GITHUB_REF", "refs/heads/other")):
                    with self.subTest(key=key), patch.dict(os.environ, {key:value}):
                        with self.assertRaises(RuntimeError):
                            approval.require_issue_command()
                for change in (
                    {"action":"edited"},
                    {"issue":{"number":2,"state":"open"}},
                    {"issue":{"number":1,"state":"open","pull_request":{}}},
                    {"comment":{"body":"/apk publish admin-auth-pilot "+sha,"user":owner}},
                    {"comment":{"body":"/apk publish customer","user":owner}},
                    {"comment":{"body":"/apk publish customer "+sha+"\nextra","user":owner}},
                    {"sender":{"login":"other","id":42,"type":"User"}}):
                    with self.subTest(change=change):
                        path.write_text(json.dumps({**event, **change}))
                        with self.assertRaises(RuntimeError):
                            approval.require_issue_command()


    def test_admin_publish_is_separate_exact_owner_command(self):
        sha = "a" * 40
        owner = {"login": "doduytan750-arch", "id": 362975011, "type": "User"}
        event = {"action": "created", "repository": {"id": 1477542537,
                    "full_name": approval.REPO, "default_branch": "main"},
                 "issue": {"number": 1, "state": "open"},
                 "comment": {"body": approval.ADMIN_ISSUE_COMMAND + " " + sha, "user": owner},
                 "sender": owner}
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / "event.json"
            env = {"GITHUB_REPOSITORY": approval.REPO, "GITHUB_REPOSITORY_ID": "1477542537",
                   "GITHUB_REF": "refs/heads/main", "GITHUB_EVENT_NAME": "issue_comment",
                   "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": sha,
                   "GITHUB_ACTOR": owner["login"], "GITHUB_ACTOR_ID": str(owner["id"]),
                   "GITHUB_EVENT_PATH": str(path)}
            with patch.dict(os.environ, env, clear=True):
                path.write_text(json.dumps(event))
                self.assertEqual(approval.issue_channel(), "admin")
                self.assertEqual(approval.require_issue_command(), (sha, owner["login"], str(owner["id"])))
                for body in (approval.ADMIN_ISSUE_COMMAND, approval.ADMIN_ISSUE_COMMAND + " " + "b"*40,
                             approval.ADMIN_ISSUE_COMMAND + " " + sha + " extra", "/apk publish admin-auth-pilot " + sha):
                    path.write_text(json.dumps({**event,"comment":{"body":body,"user":owner}}))
                    with self.assertRaises(RuntimeError):
                        approval.issue_channel()
                path.write_text(json.dumps({**event,"comment":{"body":approval.ISSUE_COMMAND+" "+sha,"user":owner}}))
                self.assertEqual(approval.issue_channel(), "customer")
                path.write_text(json.dumps(event))
                with patch.dict(os.environ,{"GITHUB_ACTOR_ID":"42"}):
                    with self.assertRaises(RuntimeError):
                        approval.issue_channel()
