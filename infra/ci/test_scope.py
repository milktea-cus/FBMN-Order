import unittest
import json
from pathlib import Path
from scope import (classify, outputs, KEYS, carry_pending_web, last_proven_web_revision,
                   carry_pending_ci, last_green_main_revision)

class ScopeTests(unittest.TestCase):
    def test_web_only(self):
        for path in ("apps/mobile/web/index.html", "infra/customer-web/proxy.mjs", ".github/workflows/customer-web-production.yml"):
            selected = classify([path])
            self.assertIn("web", selected)
            self.assertFalse(selected & {"backend", "admin", "customer", "release_infra"})

    def test_policy_only(self):
        self.assertEqual(classify(["infra/compute/gate.py", ".github/workflows/ci.yml", ".github/workflows/apk-release.yml", "apps/mobile/scripts/check_release_approval.py"]), {"policy"})
        self.assertEqual(classify(["infra/compute/production/order-deploy.mjs"]), {"backend", "policy"})

    def test_resume_implementation_always_runs_recovery_tests(self):
        for path in ("infra/compute/resume-order.mjs", "infra/compute/resume-order.test.mjs",
                     "infra/compute/resume_order_policy.py"):
            self.assertEqual(classify([path]), {"policy"})

    def test_independent_flavors(self):
        self.assertEqual(classify(["apps/mobile/lib/main_admin.dart"]), {"flutter", "admin"})
        self.assertEqual(classify(["apps/mobile/lib/main_customer.dart"]), {"flutter", "customer", "web"})
        self.assertEqual(classify(["apps/mobile/android_play_source/app/src/main/AndroidManifest.xml"]), {"customer"})
        self.assertEqual(classify(["apps/mobile/android_source/app/src/admin/res/x.png"]), {"admin"})
        package = json.loads((Path(__file__).resolve().parents[2] / "config/instance.json").read_text())["admin"]["applicationId"]
        self.assertEqual(outputs({"admin"})["matrix"], json.dumps(
            {"include": [{"flavor": "admin", "target": "lib/main_admin.dart", "package": package}]},
            separators=(",", ":")))
        self.assertEqual(outputs({"web"})["android"], "false")

    def test_shared_android_bootstrap(self):
        selected = classify(["apps/mobile/scripts/bootstrap_android.sh"])
        self.assertEqual(selected, {"admin", "customer", "release_infra"})
        self.assertEqual(outputs(selected)["android"], "true")
        self.assertEqual(classify(["apps/mobile/scripts/test_release_approval.py"]), {"policy"})

    def test_shared_and_unknown_fail_safe(self):
        self.assertEqual(classify(["apps/mobile/lib/core/app.dart"]), {"flutter", "web", "admin", "customer"})
        self.assertEqual(classify(["backend/src/server.ts"]), {"backend"})
        self.assertEqual(classify(["unclassified/new-input"]), set(KEYS))
        self.assertEqual(classify(["docs/release.md"]), set())
        self.assertEqual(classify(["infra/compute/runtime.mjs", "apps/mobile/web/index.html"]), {"backend", "web", "policy"})

    def test_main_carries_unpublished_web_only(self):
        sha = "a" * 40
        env = {"GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/heads/main",
               "GITHUB_REPOSITORY": "owner/repo"}
        run = {"path": ".github/workflows/customer-web-production.yml", "head_branch": "main",
               "event": "workflow_run", "run_attempt": 1, "status": "completed",
               "conclusion": "success", "id": 1, "head_sha": sha}
        def get(path):
            if "/runs?" in path:
                return {"workflow_runs": [run]}
            return {"jobs": [{"name": name, "status": "completed", "conclusion": "success"}
                             for name in ("publish", "publication-proof")]}
        self.assertEqual(last_proven_web_revision("owner/repo", get), sha)
        for changed, expected in ((["docs/note.md"], {"policy"}),
                                  (["apps/mobile/web/index.html"], {"policy", "web"}),
                                  (None, {"policy", "web"})):
            self.assertEqual(carry_pending_web({"policy"}, env, get=get, diff=lambda _: changed), expected)
        self.assertEqual(carry_pending_web(set(), env, get=lambda _: {"workflow_runs": []}), {"web"})
        self.assertEqual(carry_pending_web(set(), {**env, "GITHUB_EVENT_NAME": "pull_request"},
                                           get=lambda _: self.fail("PR should not query production")), set())

    def test_skipped_web_run_is_not_production_proof(self):
        run = {"path": ".github/workflows/customer-web-production.yml", "head_branch": "main",
               "event": "workflow_run", "run_attempt": 1, "status": "completed",
               "conclusion": "success", "id": 1, "head_sha": "a" * 40}
        def get(path):
            if "/runs?" in path:
                return {"workflow_runs": [run]}
            return {"jobs": [{"name": "publish", "status": "completed", "conclusion": "success"},
                             {"name": "publication-proof", "status": "completed", "conclusion": "skipped"}]}
        self.assertIsNone(last_proven_web_revision("owner/repo", get))

    def test_newer_uncertain_publication_invalidates_older_success(self):
        base = {"path": ".github/workflows/customer-web-production.yml", "head_branch": "main",
                "event": "workflow_run", "run_attempt": 1, "status": "completed",
                "conclusion": "success", "id": 1, "head_sha": "a" * 40}
        success = [{"name": name, "status": "completed", "conclusion": "success"}
                   for name in ("publish", "publication-proof")]
        newer = {**base, "id": 2, "head_sha": "b" * 40}
        env = {"GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/heads/main",
               "GITHUB_REPOSITORY": "owner/repo"}
        def check(run, jobs, expected):
            def get(path):
                if "/runs?" in path:
                    self.assertNotIn("status=success", path)
                    return {"workflow_runs": [run, base]}
                return {"jobs": jobs if "/runs/2/jobs?" in path else success}
            self.assertEqual(last_proven_web_revision("owner/repo", get), expected)
            # The revert is byte-identical to the older smoke baseline.
            self.assertEqual(carry_pending_web(set(), env, get=get, diff=lambda _: []),
                             {"web"} if expected is None else set())
        failed = [{**success[0], "conclusion": "failure"},
                  {**success[1], "conclusion": "skipped"}]
        check({**newer, "conclusion": "failure"}, failed, None)
        check({**newer, "conclusion": "cancelled"}, [], None)
        check({**newer, "status": "in_progress", "conclusion": None}, [], None)
        check({**newer, "run_attempt": 2}, success, None)
        check(newer, [{**j, "conclusion": "skipped"} for j in success], base["head_sha"])
        skipped_upload = [{**success[0], "steps": [{
            "name": "Upload versioned package with Pages Functions (production only)",
            "status": "completed", "conclusion": "skipped"}]},
            {**success[1], "conclusion": "skipped"}]
        check(newer, skipped_upload, base["head_sha"])
        check(newer, success, newer["head_sha"])

    def test_main_carries_untested_changes_from_last_green(self):
        green = {"path": ".github/workflows/ci.yml", "head_branch": "main",
                 "event": "push", "status": "completed", "conclusion": "success",
                 "head_sha": "a" * 40}
        env = {"GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/heads/main",
               "GITHUB_REPOSITORY": "owner/repo"}
        def get(path):
            return {"workflow_runs": [
                {**green, "head_sha": "b" * 40, "conclusion": "cancelled"},
                {**green, "head_sha": "c" * 40, "conclusion": "failure"},
                {**green, "head_sha": "d" * 40, "event": "pull_request"},
                green,
            ]}
        self.assertEqual(last_green_main_revision("owner/repo", get), green["head_sha"])
        def diff(sha):
            self.assertEqual(sha, green["head_sha"])
            return ["backend/src/server.ts"]
        self.assertEqual(carry_pending_ci(set(), env, get=get, diff=diff), {"backend"})
        self.assertEqual(carry_pending_ci({"policy"}, env, get=get, diff=diff),
                         {"backend", "policy"})
        self.assertEqual(carry_pending_ci({"web"}, env, get=get, diff=lambda _: []), {"web"})
        self.assertEqual(carry_pending_ci(set(), env, get=get, diff=lambda _: None), set(KEYS))
        self.assertEqual(carry_pending_ci(set(), env, get=lambda _: {"workflow_runs": []}), set(KEYS))
        self.assertEqual(carry_pending_ci({"policy"}, {**env, "GITHUB_EVENT_NAME": "pull_request"},
                                          get=lambda _: self.fail("PR queried main")), {"policy"})
