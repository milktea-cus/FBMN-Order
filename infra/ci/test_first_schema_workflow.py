import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

class FirstSchemaWorkflowTests(unittest.TestCase):
    def test_first_schema_is_exact_owner_main_only_and_legacy_preflight_unchanged(self):
        text = (ROOT / ".github/workflows/turso-first-schema.yml").read_text()
        self.assertIn("github.ref == 'refs/heads/main' && github.run_attempt == '1'", text)
        self.assertIn("github.repository_id == '1487165614' && github.repository_owner_id == '301684921' && github.actor_id == '301684921'", text)
        self.assertIn("github.event.issue.number == 2 && github.event.issue.state == 'open' && github.event.issue.pull_request == null", text)
        self.assertIn("github.event.comment.body == format('/turso bootstrap {0}', github.sha)", text)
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
        self.assertIn("first-schema-policy.py", authorize)
        self.assertLess(bootstrap.index("first-schema-policy.py"), bootstrap.index("fetch-first-schema-ci.mjs"))
        self.assertLess(bootstrap.index("fetch-first-schema-ci.mjs"), bootstrap.index("prisma-first-schema.ts"))
        self.assertNotIn("npm ", text)
        self.assertIn("startsWith(github.event.comment.body, format('/turso reconcile {0} ', github.sha))", text)
        self.assertNotIn("prisma deploy", text)
        self.assertIn("ref: ${{ github.sha }}", text)
        self.assertIn("ref: 1287b4e24e33e834bf1331307987d6d7e20f0b8e", text)
        self.assertIn('run: bun "$RUNNER_TEMP/fbmn-prisma-cli/prisma-first-schema.ts"', text)

if __name__ == "__main__":
    unittest.main()
