import copy
import sys
import unittest
from unittest.mock import patch
from pathlib import Path
from urllib.parse import urlparse
from test_instance import fixture, event

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "infra/instance"))
from release_policy import (api, preflight, inventory, customer_inventory, verify_observed_targets,
                            verify_ci_jobs, verify_environment, INSTANCE_ENV, CUSTOMER_ENV)
from manifest import load_json

HEAD = "a" * 40
PR_HEAD = "b" * 40


class FakeGithub:
    def __init__(self, instance, platform, customer=False):
        self.instance = instance
        self.target = platform if customer else instance
        self.repo = platform["customer"]["releaseRepository"] if customer else instance["repository"]
        self.name = CUSTOMER_ENV if customer else INSTANCE_ENV
        self.policy = {"schemaVersion": 1, "environmentId": 9, "target": copy.deepcopy(self.target),
                       "inventory": customer_inventory(platform) if customer else inventory(instance)}
        self.main = HEAD
        self.ci = "success"
        self.pr_ci = "success"
        self.branch = "main"
        self.permission = "admin"
        self.actual_id = self.repo["id"]
        self.owner_type = self.repo["ownerType"]
        self.calls = []
        self.merge = True

    def __call__(self, path):
        import json
        self.calls.append(path)
        prefix = "repos/" + self.repo["fullName"]
        assert path.startswith(prefix)
        p = path[len(prefix):]
        repo = {"id": self.actual_id, "full_name": self.repo["fullName"],
                "owner": {"id": self.repo["ownerId"], "type": self.owner_type}, "default_branch": "main"}
        if p == "":
            return repo
        if p == "/environments/" + self.name:
            return {"name": self.name, "id": 9, "deployment_branch_policy":
                    {"custom_branch_policies": True, "protected_branches": False}}
        if "/deployment-branch-policies?" in p:
            return {"total_count": 1, "branch_policies": [{"name": self.branch, "type": "branch"}]}
        if p.endswith("/variables/FBMN_RELEASE_POLICY"):
            return {"name": "FBMN_RELEASE_POLICY", "value": json.dumps(self.policy)}
        if p == "/collaborators/owner/permission":
            return {"permission": self.permission, "user":
                    {"id": self.repo["releaseActorId"], "login": "owner", "type": "User"}}
        if p.startswith("/issues/"):
            return {"number": self.repo["issue"], "state": "open"}
        if p == "/git/ref/heads/main":
            return {"object": {"sha": self.main}}
        if p.startswith("/actions/runs?"):
            main = "branch=main&" in p
            return {"workflow_runs": [{"id": 10 if main else 11, "path": ".github/workflows/ci.yml",
                     "event": "push" if main else "pull_request", "head_branch": "main" if main else "review",
                     "head_sha": HEAD if main else PR_HEAD, "status": "completed",
                     "conclusion": self.ci if main else self.pr_ci, "run_attempt": 1,
                     "repository": {"id": self.repo["id"]}, "head_repository": {"id": self.repo["id"]}}]}
        if "/attempts/1/jobs?" in p:
            names = ["scope", "ci-result", "release-policy", "backend", "flutter", "customer-web", "release-infra",
                     "android (admin, lib/main_admin.dart, " + self.instance["admin"]["applicationId"] + ")",
                     "android (customer, lib/main_customer.dart, vn.fbmn.order)"]
            return {"total_count": len(names), "jobs": [{"name": name, "status": "completed", "conclusion": "success"} for name in names]}
        pr = {"number": 3, "merge_commit_sha": HEAD, "merged_at": "fixture",
              "base": {"ref": "main", "repo": {"id": self.repo["id"]}},
              "head": {"ref": "review", "sha": PR_HEAD, "repo": {"id": self.repo["id"]}}}
        if p.startswith("/commits/" + HEAD + "/pulls"):
            return [pr]
        if p == "/pulls/3":
            return {**pr, "merged": self.merge}
        raise AssertionError("unexpected GitHub path " + p)


class ProtectedReleaseTests(unittest.TestCase):
    def setUp(self):
        self.a = fixture("a", 101)
        self.b = fixture("b", 102)
        self.platform = load_json(ROOT / "config/platform.json")
        self.platform["customer"].update({"playReleaseEnabled": True, "signerSha256": "c" * 64,
            "uploadSignerSha256": "d" * 64, "firebaseProjectId": "customer-shared",
            "firebaseAppId": "1:123456:android:123456789abc",
            "resolverOrigin": "https://routes.example.com", "relayOrigin": "https://relay.example.com"})
        self.platform["control"]["origin"] = "https://control.example.com"

    def test_instance_policy_and_exact_ci(self):
        env, e = event(self.a)
        get = FakeGithub(self.a, self.platform)
        plan = preflight("api", self.a, self.platform, env, e, get)
        self.assertEqual(plan["mainCiRun"], 10)
        self.assertEqual(plan["prCiRun"], 11)
        self.assertFalse(plan["productionAuthorized"])
        self.assertEqual(plan["plan"]["instanceId"], self.a["instanceId"])
        for field, bad in (("main", "c"*40), ("ci", "failure"), ("pr_ci", "failure"),
                           ("branch", "*"), ("permission", "write"), ("actual_id", 999), ("owner_type", "Organization"), ("merge", False)):
            invalid = FakeGithub(self.a, self.platform)
            setattr(invalid, field, bad)
            with self.subTest(field=field), self.assertRaises(ValueError):
                preflight("api", self.a, self.platform, env, e, invalid)

    def test_organization_release_actor_must_be_current_admin(self):
        self.a["repository"].update({"ownerType": "Organization", "ownerId": 987654, "releaseActorId": 246810})
        env, e = event(self.a)
        get = FakeGithub(self.a, self.platform)
        self.assertFalse(preflight("api", self.a, self.platform, env, e, get)["productionAuthorized"])
        get.permission = "write"
        with self.assertRaises(ValueError):
            preflight("api", self.a, self.platform, env, e, get)
        for actor in ("987654", "42"):
            with self.assertRaises(ValueError):
                preflight("api", self.a, self.platform, {**env, "GITHUB_ACTOR_ID": actor}, e, get)

    def test_environment_credential_is_used_only_for_exact_read(self):
        path = "repos/example/fbmn-a/environments/fbmn-instance-production/variables/FBMN_RELEASE_POLICY"
        with patch.dict("os.environ", {"GH_TOKEN": "job-fixture", "FBMN_POLICY_READ_TOKEN": "policy-fixture"}, clear=True), \
                patch("release_policy.subprocess.run") as run:
            run.return_value.stdout = "{}"
            api(path)
            self.assertEqual(run.call_args.kwargs["env"]["GH_TOKEN"], "policy-fixture")
            self.assertNotIn("FBMN_POLICY_READ_TOKEN", run.call_args.kwargs["env"])
            self.assertEqual(run.call_args.args[0], ["gh", "api", "--hostname", "github.com", "--method", "GET", path])
            api("repos/example/fbmn-a")
            self.assertEqual(run.call_args.kwargs["env"]["GH_TOKEN"], "job-fixture")
            self.assertNotIn("FBMN_POLICY_READ_TOKEN", run.call_args.kwargs["env"])
        with patch.dict("os.environ", {"GH_TOKEN": "job-fixture"}, clear=True), patch("release_policy.subprocess.run") as run:
            with self.assertRaises(ValueError):
                api(path)
            run.assert_not_called()

    def test_cross_instance_and_protected_policy_mismatch(self):
        env, e = event(self.a)
        wrong = FakeGithub(self.a, self.platform)
        wrong.policy["target"] = self.b
        with self.assertRaises(ValueError):
            preflight("api", self.a, self.platform, env, e, wrong)
        for resource in inventory(self.a):
            wrong = FakeGithub(self.a, self.platform)
            wrong.policy["inventory"][resource] = inventory(self.b)[resource]
            # Same Cloudflare account is allowed, but each resource differs.
            with self.subTest(resource=resource), self.assertRaises(ValueError):
                preflight("api", self.a, self.platform, env, e, wrong)
        with self.assertRaises(ValueError):
            preflight("web", self.a, self.platform, env, e, FakeGithub(self.a, self.platform))
        with self.assertRaises(ValueError):
            preflight("api", self.b, self.platform, env, e, FakeGithub(self.b, self.platform))

    def test_disabled_current_configuration_has_no_network(self):
        def no_calls(_):
            raise AssertionError("locked configuration accessed API")
        m = load_json(ROOT / "config/instance.json")
        p = load_json(ROOT / "config/platform.json")
        for kind in ("api", "web", "database", "admin", "customer"):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                preflight(kind, m, p, {}, {}, no_calls)

    def test_customer_canonical_pipeline_is_not_an_instance_release(self):
        r = self.platform["customer"]["releaseRepository"]
        env = {"GITHUB_REPOSITORY": r["fullName"], "GITHUB_REPOSITORY_ID": str(r["id"]),
               "GITHUB_REPOSITORY_OWNER_ID": str(r["ownerId"]), "GITHUB_ACTOR_ID": str(r["ownerId"]),
               "GITHUB_ACTOR": "owner", "GITHUB_REF": "refs/heads/main",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": HEAD}
        e = {"inputs": {"confirm": "PUBLISH-CUSTOMER " + HEAD}}
        get = FakeGithub(self.a, self.platform, customer=True)
        plan = preflight("customer", self.a, self.platform, env, e, get)
        self.assertEqual(plan["plan"]["distribution"], "google-play")
        self.assertNotIn("resources", plan["plan"])
        self.assertNotIn("instanceId", plan["plan"])
        for unrelated in (None, {"admin": {"applicationId": None}}, {"admin": {"applicationId": "vn.fbmn.order"}}, {}):
            self.assertEqual(preflight("customer", unrelated, self.platform, env, e, get), plan)
        for change in ({"GITHUB_REPOSITORY_ID": "102"}, {"GITHUB_REPOSITORY": self.b["repository"]["fullName"]},
                       {"GITHUB_EVENT_NAME": "issue_comment"}, {"GITHUB_REF": "refs/heads/pr"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                preflight("customer", self.a, self.platform, {**env, **change}, e, get)
        with self.assertRaises(ValueError):
            preflight("customer", self.a, self.platform, env, {"inputs": {"confirm": "PUBLISH-CUSTOMER"}}, get)

    def test_customer_ci_allows_only_one_valid_admin_job(self):
        names = ["scope", "ci-result", "release-policy", "backend", "flutter", "customer-web", "release-infra",
                 "android (customer, lib/main_customer.dart, vn.fbmn.order)"]
        def jobs(extra):
            return [{"name": n, "status": "completed", "conclusion": "success"} for n in names + extra]
        verify_ci_jobs(jobs([]), None)
        verify_ci_jobs(jobs(["android (admin, lib/main_admin.dart, vn.fbmn.sales.a)"]), None)
        for extra in (["android (admin, lib/main_admin.dart, vn.fbmn.order)"],
                      ["android (admin, lib/main_admin.dart, vn.tando.sales)"],
                      ["android (admin, lib/main_admin.dart, vn.fbmn.sales.a)",
                       "android (admin, lib/main_admin.dart, vn.fbmn.sales.b)"]):
            with self.assertRaises(ValueError):
                verify_ci_jobs(jobs(extra), None)
        with self.assertRaises(ValueError):
            verify_ci_jobs(jobs(["android (admin, lib/main_admin.dart, vn.fbmn.sales.b)"]), "vn.fbmn.sales.a")

    def test_provider_identity_is_exact_not_a_partial_match(self):
        expected = inventory(self.a)
        verify_observed_targets(expected, expected)
        for change in ({**expected, "images": {**expected["images"], "publicBucket": True}},
                       {**expected, "adminRelease": {**expected["adminRelease"], "signerSha256": "f"*64}},
                       {k:v for k,v in expected.items() if k!="turso"}):
            with self.assertRaises(ValueError):
                verify_observed_targets(expected, change)


if __name__ == "__main__":
    unittest.main()
