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
        self.assertNotIn("secrets.", text)
        self.assertNotIn("prisma deploy", text)
        self.assertIn("ref: ${{ github.sha }}", text)
        self.assertIn("ref: c8abdd845d585d8bcb06d798f693fe82369566e6", text)
        self.assertIn('run: bun "$RUNNER_TEMP/fbmn-prisma-cli/prisma-first-schema.ts"', text)

if __name__ == "__main__":
    unittest.main()
