import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

class FirstSchemaWorkflowTests(unittest.TestCase):
    def test_first_schema_is_exact_owner_main_only_and_legacy_preflight_unchanged(self):
        text, _ = (ROOT / ".github/workflows/turso-first-schema.yml").read_text().split("  resume-existing:\n", 1)
        self.assertIn("github.ref == 'refs/heads/main' && github.run_attempt == '1'", text)
        self.assertIn("github.repository_id == '1487165614' && github.repository_owner_id == '301684921' && github.actor_id == '301684921'", text)
        self.assertIn("github.event.issue.number == 2 && github.event.issue.state == 'open' && github.event.issue.pull_request == null", text)
        self.assertIn("github.event.comment.body == format('/deploy fbmn api {0}', github.sha)", text)
        self.assertIn("types: [created]", text)
        self.assertIn("id-token: write", text)
        self.assertNotIn("workflow_dispatch:", text)
        self.assertNotIn("pull_request_target:", text)
        self.assertEqual(text.count("secrets.FBMN_POLICY_READ_TOKEN"), 2)
        self.assertEqual(text.count("secrets."), 2)
        self.assertIn("needs: authorize", text)
        self.assertIn("environment: fbmn-instance-production", text)
        self.assertEqual(text.count("id-token: write"), 1)
        authorize, bootstrap = text.split("  bootstrap:\n")
        self.assertNotIn("id-token: write", authorize)
        self.assertNotIn("concurrency:", authorize)
        self.assertIn("concurrency:\n      group: fbmn-first-schema", bootstrap)
        self.assertIn("first-schema-policy.py", authorize)
        self.assertLess(bootstrap.index("first-schema-policy.py"), bootstrap.index("fetch-first-schema-ci.mjs"))
        self.assertLess(bootstrap.index("fetch-first-schema-ci.mjs"), bootstrap.index("prisma-api-deploy.ts"))
        self.assertNotIn("npm ", text)
        self.assertIn("run: node shared-first-schema/scripts/prisma-first-schema-reconcile.mjs", bootstrap)
        self.assertIn("Stop only the exact owned unpromoted version (independent of CI archive)", bootstrap)
        self.assertIn("startsWith(github.event.comment.body, format('/turso reconcile {0} ', github.sha))", text)
        self.assertNotIn("prisma deploy", text)
        self.assertNotIn("/turso bootstrap", text)
        self.assertIn("ref: ${{ github.sha }}", text)
        self.assertIn("ref: b60c5048eb9f27b328796ace0fb3fcc841075154", text)
        self.assertIn('run: bun "$RUNNER_TEMP/fbmn-prisma-cli/prisma-api-deploy.ts"', text)

    def test_resume_exact_existing_order_version_only(self):
        full = (ROOT / ".github/workflows/turso-first-schema.yml").read_text()
        legacy, resume = full.split("  resume-existing:\n", 1)
        self.assertIn("github.ref == 'refs/heads/main' && github.run_attempt == '1'", resume)
        self.assertIn("github.repository_id == '1487165614' && github.repository_owner_id == '301684921' && github.actor_id == '301684921'", resume)
        self.assertIn("github.event.issue.number == 2 && github.event.issue.state == 'open' && github.event.issue.pull_request == null", resume)
        self.assertIn("github.event.comment.body == format('/resume fbmn order {0} cpv_bshfnqdwe3vafvfu2owdkga7', github.sha)", resume)
        self.assertIn("environment: fbmn-instance-production", resume)
        self.assertIn("concurrency:\n      group: fbmn-first-schema", resume)
        self.assertEqual(resume.count("id-token: write"), 1)
        self.assertEqual(resume.count("secrets.FBMN_POLICY_READ_TOKEN"), 1)
        self.assertEqual(full.count("secrets."), 3)
        self.assertEqual(full.count("id-token: write"), 2)
        self.assertNotIn("workflow_dispatch:", full)
        self.assertNotIn("pull_request_target:", full)
        self.assertLess(resume.index("resume_order_policy.py"), resume.index("fetchVerifiedApiArchive"))
        self.assertLess(resume.index("fetchVerifiedApiArchive"), resume.index("resume-order.mjs"))
        self.assertIn("ref: 098eea729fc34fbf8a0d949e2a1fd19f0c0b1d80", resume)
        self.assertIn('dir="$RUNNER_TEMP/fbmn-prisma-cli"', resume)
        self.assertNotIn("npm ", resume)
        self.assertNotIn("prisma-api-deploy.ts", resume)
        self.assertNotIn("prisma-first-schema-reconcile.mjs", resume)
        self.assertNotIn("prisma deploy", resume)
        self.assertNotIn("/turso bootstrap", resume)

    def test_every_main_revision_has_an_artifact_producer(self):
        ci = (ROOT / ".github/workflows/ci.yml").read_text()
        scope, backend = ci.split("  backend:\n", 1)
        fallback = "github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.scope.outputs.backend == 'false'"
        self.assertEqual(scope.count(fallback), 5)
        self.assertIn("Build and test production API artifact when backend is skipped", scope)
        for part in (scope, backend):
            self.assertIn("Retain exactly the tested production API and deployment SDK", part)
            self.assertIn("fbmn-production-api-${{ github.sha }}-${{ github.run_attempt }}", part)
            self.assertIn("pack-first-schema.sh", part)
        self.assertIn("if: needs.scope.outputs.backend == 'true'", backend)

if __name__ == "__main__":
    unittest.main()
