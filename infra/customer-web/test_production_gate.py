import unittest
from unittest.mock import patch
from production_gate import verify_compatible_api, verify_web_release, expected_push_state
from gate import REPO, OWNER_ID

SHA = "a" * 40
PREFIX = "repos/" + REPO

class ProductionGateTests(unittest.TestCase):
    @patch("production_gate.verify_compatible_api")
    @patch("production_gate.verify_release")
    @patch("production_gate.event_authorization")
    def test_owner_and_main_release_authorization(self, auth, release, receipt):
        auth.return_value = (SHA, "owner", "1")
        with self.assertRaises(RuntimeError):
            verify_web_release({}, {})
        release.assert_not_called()
        auth.return_value = (SHA, "owner", OWNER_ID)
        receipt.return_value = SHA
        self.assertEqual(verify_web_release({}, {}), SHA)
        auth.assert_called_with({}, {}, command="/deploy web production", require_sha=True, suffix="")
        release.assert_called_once()
        receipt.assert_called_once()

    @patch("production_gate.verify_compatible_api")
    @patch("production_gate.verify_release")
    @patch("production_gate.event_authorization")
    def test_pause_requires_exact_explicit_command(self, auth, release, receipt):
        env = {"GITHUB_SHA": SHA}
        event = {"comment": {"body": "/deploy web production " + SHA + " paused"}}
        auth.return_value = (SHA, "owner", OWNER_ID)
        receipt.return_value = SHA
        receipt.return_value = SHA
        self.assertEqual(expected_push_state(env, event), "paused")
        self.assertEqual(verify_web_release(env, event), SHA)
        auth.assert_called_once_with(env, event, command="/deploy web production", require_sha=True, suffix=" paused")
        for body in ("/deploy web production " + SHA, "/deploy web production " + SHA + " paused ",
                     "/deploy web production " + "b" * 40 + " paused"):
            self.assertEqual(expected_push_state(env, {"comment": {"body": body}}), "ready")

    @patch("production_gate.verify_ci_jobs")
    @patch("production_gate.verify_release")
    @patch("production_gate.verify_compatible_api")
    def test_automatic_web_only_after_exact_main_ci(self, receipt, release, verify):
        receipt.return_value = "b" * 40
        from gate import REPO_ID
        env = {"GITHUB_EVENT_NAME":"workflow_run", "GITHUB_REPOSITORY":REPO,
               "GITHUB_REPOSITORY_ID":str(REPO_ID), "GITHUB_REF":"refs/heads/main",
               "GITHUB_SHA":SHA, "GITHUB_ACTOR":"owner", "GITHUB_ACTOR_ID":OWNER_ID,
               "GITHUB_RUN_ATTEMPT":"1"}
        event = {"action":"completed","repository":{"id":REPO_ID},"workflow_run":{
            "id":1,"path":".github/workflows/ci.yml","event":"push","head_branch":"main",
            "head_sha":SHA,"conclusion":"success","status":"completed","actor":{"id":int(OWNER_ID)}}}
        def get(path):
            return {"jobs":[{"name":"customer-web","conclusion":"success"}]}
        self.assertEqual(verify_web_release(env,event,get), "b" * 40)
        release.assert_called_once_with(SHA, "owner", OWNER_ID, get)
        receipt.assert_called_once_with(SHA, get, schema=True)
        for reason in ("merged PR required", "exact main CI has not passed"):
            release.side_effect = RuntimeError(reason)
            receipt.reset_mock()
            with self.assertRaisesRegex(RuntimeError, reason):
                verify_web_release(env, event, get)
            receipt.assert_not_called()
        release.side_effect = None
        self.assertIsNone(verify_web_release(env,event,lambda p: {"jobs":[{"name":"customer-web","conclusion":"skipped"}]}))
        for change in ({"head_sha":"c"*40}, {"event":"pull_request"}, {"conclusion":"failure"}):
            with patch.dict(event["workflow_run"], change), self.assertRaises(RuntimeError):
                verify_web_release(env,event,get)

if __name__ == "__main__":
    unittest.main()
