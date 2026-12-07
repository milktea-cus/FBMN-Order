import copy
import unittest

import gate

SHA = "a" * 40
HEAD = "b" * 40
USER = {"id": 42, "login": "maintainer", "type": "User"}
ENV = {
    "GITHUB_REPOSITORY": gate.REPO, "GITHUB_REPOSITORY_ID": str(gate.REPO_ID),
    "GITHUB_EVENT_NAME": "issue_comment", "GITHUB_REF": "refs/heads/main",
    "GITHUB_RUN_ATTEMPT": "1", "GITHUB_SHA": SHA,
    "GITHUB_ACTOR": "maintainer", "GITHUB_ACTOR_ID": "42",
}
EVENT = {
    "action": "created", "repository": {"id": gate.REPO_ID, "full_name": gate.REPO, "default_branch": "main"},
    "issue": {"number": 1, "state": "open"},
    "comment": {"body": "/deploy production " + SHA, "user": USER},
    "sender": USER,
}

class ProductionGateTests(unittest.TestCase):
    def test_exact_command(self):
        self.assertEqual(gate.event_authorization(ENV, EVENT), (SHA, "maintainer", "42"))
        for value in ["/deploy preview", "/deploy production " + HEAD, "/deploy production\nrun", "/deploy production; echo x"]:
            event = copy.deepcopy(EVENT)
            event["comment"]["body"] = value
            with self.assertRaises(RuntimeError):
                gate.event_authorization(ENV, event)

    def test_reject_other_context(self):
        for key, value in [("GITHUB_REF", "refs/heads/preview"), ("GITHUB_RUN_ATTEMPT", "2"),
                           ("GITHUB_EVENT_NAME", "push"), ("GITHUB_REPOSITORY_ID", "1")]:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                gate.event_authorization({**ENV, key: value}, EVENT)
        for change in ("pr", "bot", "edited", "other_issue"):
            event = copy.deepcopy(EVENT)
            if change == "pr":
                event["issue"]["pull_request"] = {}
            elif change == "bot":
                event["comment"]["user"]["type"] = "Bot"
            elif change == "edited":
                event["action"] = "edited"
            else:
                event["issue"]["number"] = 2
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                gate.event_authorization(ENV, event)

    def test_main_ci_on_second_page(self):
        run = {"id": 42, "path": ".github/workflows/ci.yml", "head_sha": SHA,
               "head_branch": "main", "event": "push", "status": "completed", "conclusion": "success"}
        pages = []
        def get(path):
            if "/git/ref/" in path:
                return {"object": {"sha": SHA}}
            if "/actions/runs?" in path:
                page = int(path.rsplit("=", 1)[1])
                pages.append(page)
                return {"workflow_runs": [{**run, "path": ".github/workflows/api-production.yml"}] * 100 if page == 1 else [run]}
            if "/actions/runs/42/jobs?" in path:
                return {"jobs": [{"name": n, "status": "completed", "conclusion": "success"} for n in gate.CHECKS]}
            raise AssertionError(path)
        gate.verify_main_ci(SHA, get)
        self.assertEqual(pages, [1, 2])

    def test_main_ci_requires_all_six_exact_jobs(self):
        names = {
            "backend", "flutter", "release-infra", "customer-web",
            "android (admin, lib/main_admin.dart, vn.tando.sales)",
            "android (customer, lib/main_customer.dart, vn.tando.order)",
        }
        self.assertEqual(gate.CHECKS, names)
        run = {"id": 1, "path": ".github/workflows/ci.yml", "head_sha": SHA,
               "head_branch": "main", "event": "push", "status": "completed", "conclusion": "success"}
        jobs = [{"name": n, "status": "completed", "conclusion": "success"} for n in sorted(names)]
        def verify(actual_jobs):
            def get(path):
                if "/git/ref/" in path:
                    return {"object": {"sha": SHA}}
                if "/actions/runs?" in path:
                    return {"workflow_runs": [run]}
                if "/actions/runs/1/jobs?" in path:
                    return {"jobs": actual_jobs}
                raise AssertionError(path)
            gate.verify_main_ci(SHA, get)
        verify(jobs)
        for invalid in (
            [j for j in jobs if j["name"] != "customer-web"],
            [{**j, "conclusion": "failure"} if j["name"] == "customer-web" else j for j in jobs],
            [{**j, "conclusion": "skipped"} if j["name"] == "customer-web" else j for j in jobs],
            jobs + [jobs[0]],
            [{**j, "name": "unrelated"} if j["name"] == "customer-web" else j for j in jobs],
        ):
            with self.subTest(jobs=invalid), self.assertRaises(RuntimeError):
                verify(invalid)

    def test_intake_release_requires_successful_exact_main_proof_jobs(self):
        runs = [
            {"id": 1, "path": ".github/workflows/ci.yml", "event": "push"},
            {"id": 2, "path": ".github/workflows/api-production.yml", "event": "issue_comment"},
            {"id": 3, "path": ".github/workflows/turso-production.yml", "event": "issue_comment"},
        ]
        runs = [{**r, "head_sha": SHA, "head_branch": "main", "run_attempt": 1,
                 "status": "completed", "conclusion": "success"} for r in runs]

        def job(name):
            return {"name": name, "status": "completed", "conclusion": "success", "steps": []}

        all_jobs = {
            1: [job(name) for name in gate.CHECKS],
            2: [job("gate"), job("deploy"), job("api-release-proof")],
            3: [job("gate"), job("database"), job("sales-release-proof")],
        }

        def verify(actual_runs=runs, actual_jobs=all_jobs):
            def get(path):
                if "/git/ref/" in path:
                    return {"object": {"sha": SHA}}
                if "/actions/runs?" in path:
                    return {"workflow_runs": actual_runs}
                if "/jobs?" in path:
                    return {"jobs": actual_jobs[int(path.split("/actions/runs/")[1].split("/")[0])]}
                raise AssertionError(path)
            gate.verify_intake_rollout(SHA, get)

        # Real regression: job-level results present, every steps array empty.
        verify()
        for run_id in (2, 3):
            for invalid in (
                all_jobs[run_id][:-1],
                all_jobs[run_id] + [all_jobs[run_id][-1]],
                [{**j, "conclusion": "skipped"} if i == 2 else j
                 for i, j in enumerate(all_jobs[run_id])],
                [{**j, "conclusion": "failure"} if i == 1 else j
                 for i, j in enumerate(all_jobs[run_id])],
                [{**j, "status": "in_progress"} if i == 2 else j
                 for i, j in enumerate(all_jobs[run_id])],
                [{**j, "name": "unrelated-proof"} if i == 2 else j
                 for i, j in enumerate(all_jobs[run_id])],
            ):
                with self.subTest(run=run_id, jobs=invalid), self.assertRaisesRegex(RuntimeError, "successful combined sales migration"):
                    verify(actual_jobs={**all_jobs, run_id: invalid})
            for change in ({"head_sha": HEAD}, {"head_branch": "other"},
                           {"event": "workflow_dispatch"}, {"run_attempt": 2},
                           {"status": "in_progress"}, {"conclusion": "failure"}):
                with self.subTest(run=run_id, change=change), self.assertRaisesRegex(RuntimeError, "successful combined sales migration"):
                    verify(actual_runs=[{**r, **change} if r["id"] == run_id else r for r in runs])


    def test_release_gates(self):
        def fake_get(path, failure=None):
            if "/permission" in path:
                return {"permission": "read" if failure == "actor" else "write", "user": USER}
            if "/git/ref/" in path:
                return {"object": {"sha": HEAD if failure == "main" else SHA}}
            if "/actions/runs?branch=main&per_page=100" in path:
                run = {"id": 1, "path": ".github/workflows/ci.yml", "head_sha": SHA,
                       "head_branch": "main", "event": "push", "status": "completed", "conclusion": "success"}
                changes = {"wrong-workflow": {"path": ".github/workflows/apk-release.yml"},
                           "wrong-sha": {"head_sha": HEAD}, "wrong-branch": {"head_branch": "feature"},
                           "wrong-event": {"event": "pull_request"}, "unfinished": {"status": "in_progress"},
                           "failed-run": {"conclusion": "failure"}}
                run.update(changes.get(failure, {}))
                # A successful unrelated workflow must not substitute for CI.
                return {"workflow_runs": [{**run, "id": 2, "path": ".github/workflows/api-production.yml"}, run]}
            if "/actions/runs/" in path:
                return {"jobs": [{"name": n, "status": "completed", "conclusion": "failure" if failure == "ci" else "success"}
                                 for n in gate.CHECKS]}
            if "/commits/" in path:
                return [] if failure == "no-pr" else [{"number": 11, "merge_commit_sha": SHA, "merged_at": "now", "base": {"ref": "main"}}]
            if "/pulls/" in path:
                return {"number": 11, "merged": failure != "unmerged",
                        "merge_commit_sha": HEAD if failure == "wrong-merge" else SHA,
                        "head": {"sha": "" if failure == "missing-head" else HEAD}}
            # No CodeRabbit/Codex API is available in this fixture. A deploy
            # with a merged PR and green exact-main CI must still pass.
            raise AssertionError(path)
        gate.verify_release(SHA, "maintainer", "42", fake_get)
        for failure in ("actor", "main", "ci", "no-pr", "unmerged", "wrong-merge", "missing-head", "wrong-workflow", "wrong-sha",
                        "wrong-branch", "wrong-event", "unfinished", "failed-run"):
            with self.subTest(failure=failure), self.assertRaises(RuntimeError):
                gate.verify_release(SHA, "maintainer", "42", lambda p: fake_get(p, failure))

if __name__ == "__main__":
    unittest.main()
