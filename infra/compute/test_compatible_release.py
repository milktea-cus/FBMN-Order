import unittest
from unittest.mock import patch
import gate

SHA = "a" * 40
LIVE = "b" * 40
SCHEMA = "c" * 40

def job(name, conclusion="success"):
    return {"name": name, "status": "completed", "conclusion": conclusion}

class ScopedReleaseTests(unittest.TestCase):
    def test_scope_receipt(self):
        jobs = [job("scope"), job("ci-result"), job("release-policy"), job("customer-web"),
                job("backend", "skipped"), job("flutter", "skipped"),
                job("release-infra", "skipped"), job("android", "skipped")]
        gate.verify_ci_jobs(jobs)
        for invalid in (jobs[1:], jobs + [jobs[0]], [job("scope"), job("ci-result")],
                        [job("ci-result", "failure") if j["name"] == "ci-result" else j for j in jobs]):
            with self.assertRaises(RuntimeError):
                gate.verify_ci_jobs(invalid)

    def get(self, path, *, changed=False, missing=False, bad_schema=False, newer=None):
        if "/git/ref/" in path:
            return {"object": {"sha": SHA}}
        if "/git/trees/" in path:
            rev = path.split("/git/trees/")[1].split("?")[0]
            return {"truncated": False, "tree": [
                {"type": "blob", "path": "backend/src/server.ts", "mode": "100644",
                 "sha": "different" if changed and rev == LIVE else "same"},
                {"type": "blob", "path": "backend/prisma/schema.prisma", "mode": "100644",
                 "sha": "different" if (bad_schema and rev == SCHEMA) or (newer == "different" and rev == "d" * 40) else "same-schema"},
                {"type": "blob", "path": "infra/compute/runtime.mjs", "mode": "100644", "sha": "runtime"},
                {"type": "blob", "path": "infra/compute/gate.py", "mode": "100644", "sha": rev},
            ]}
        if "/actions/runs?" in path:
            common = {"head_branch": "main", "event": "issue_comment", "run_attempt": 1, "status": "completed", "conclusion": "success"}
            recent = []
            if newer:
                recent.append({**common, "id": 3, "path": ".github/workflows/turso-production.yml",
                               "head_sha": "d" * 40 if newer == "different" else SCHEMA,
                               "conclusion": "failure" if newer == "failure" else "success",
                               "run_attempt": 2 if newer == "rerun" else 1,
                               "status": "in_progress" if newer == "running" else
                                         "queued" if newer == "queued" else "completed"})
            return {"workflow_runs": recent + [
                {**common, "id": 1, "path": ".github/workflows/api-production.yml", "head_sha": LIVE},
                {**common, "id": 2, "path": ".github/workflows/turso-production.yml", "head_sha": SCHEMA},
            ]}
        if "/actions/runs/1/jobs?" in path:
            return {"jobs": [job("gate"), job("deploy"), job("api-release-proof", "skipped" if missing else "success")]}
        if "/actions/runs/2/jobs?" in path:
            return {"jobs": [job("gate"), job("database"), job("sales-release-proof")]}
        if "/actions/runs/3/jobs?" in path:
            self.assertIn("filter=all", path)
            if newer in ("queued", "empty"):
                return {"jobs": []}
            if newer == "rejected":
                return {"jobs": [job("gate", "failure")]}
            if newer == "running":
                return {"jobs": [job("gate"), {"name": "database", "status": "queued", "conclusion": None}]}
            if newer in ("rerun", "racing-rerun"):
                return {"jobs": [job("gate"), job("database", "failure"), job("gate", "failure")]}
            if newer == "observed":
                return {"jobs": [job("database", "failure")]}
            conclusion = "skipped" if newer == "unrelated" else "success"
            return {"jobs": [job("gate", conclusion), job("database", conclusion),
                             job("sales-release-proof", "failure" if newer == "failure" else conclusion)]}
        raise AssertionError(path)

    @patch("gate.live_api_revision", return_value=LIVE)
    def test_web_and_apk_reuse_same_backend_inputs(self, live):
        self.assertEqual(gate.verify_compatible_api(SHA, self.get, origin=gate.API_ORIGIN), LIVE)
        self.assertEqual(gate.verify_compatible_api(SHA, self.get, origin=gate.API_ORIGIN, schema=True), LIVE)
        for kwargs in ({"changed": True}, {"missing": True}, {"bad_schema": True}):
            with self.assertRaises(RuntimeError):
                gate.verify_compatible_api(SHA, lambda p: self.get(p, **kwargs), origin=gate.API_ORIGIN, schema=True)

    @patch("gate.live_api_revision", return_value=LIVE)
    def test_latest_actual_turso_attempt_controls_reuse(self, live):
        for newer in ("unrelated", "queued", "empty", "rejected"):
            with self.subTest(newer=newer):
                self.assertEqual(gate.verify_compatible_api(
                    SHA, lambda p: self.get(p, newer=newer), origin=gate.API_ORIGIN, schema=True), LIVE)
        for newer in ("failure", "different", "running", "rerun", "racing-rerun", "observed"):
            with self.subTest(newer=newer), self.assertRaisesRegex(RuntimeError, "latest Turso"):
                gate.verify_compatible_api(SHA, lambda p: self.get(p, newer=newer),
                                           origin=gate.API_ORIGIN, schema=True)
            # Web does not need a schema receipt.
            self.assertEqual(gate.verify_compatible_api(
                SHA, lambda p: self.get(p, newer=newer), origin=gate.API_ORIGIN), LIVE)

    def test_receipt_jobs_always_reads_every_attempt_and_page(self):
        calls = []
        def get(path):
            calls.append(path)
            return {"jobs": [job("gate")] * 100 if path.endswith("page=1") else [job("database")]}
        jobs = gate.receipt_jobs({"id": 9, "run_attempt": 1}, get)
        self.assertEqual(len(jobs), 101)
        self.assertEqual(len(calls), 2)
        self.assertTrue(all("filter=all" in path for path in calls))
