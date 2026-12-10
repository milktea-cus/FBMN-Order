from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/provider-inventory.yml'
INSPECTOR_SHA = 'd31b1980af165f49c7a2d19197ccbc4015a86ef5'


class ProviderInventoryWorkflowTest(unittest.TestCase):
    def test_uses_order_identity_and_exact_owner_main_guard(self):
        text = WORKFLOW.read_text()
        for guard in ("github.ref == 'refs/heads/main'", "github.repository_id == '1487165614'",
                      "github.repository_owner_id == '301684921'", "github.actor_id == '301684921'",
                      "format('/inspect fbmn providers {0}', github.sha)"):
            self.assertIn(guard, text)
        self.assertNotIn('pull_request:', text)

    def test_shared_source_is_immutable_without_shared_credentials(self):
        text = WORKFLOW.read_text()
        self.assertIn('repository: milktea-cus/FBMN-Control\n          ref: ' + INSPECTOR_SHA, text)
        self.assertIn('run: node inspector/scripts/prisma-inventory.mjs', text)
        self.assertEqual(text.count('persist-credentials: false'), 2)
        self.assertNotIn('secrets.', text)
        self.assertNotIn('PRISMA_SERVICE_TOKEN:', text)
        for action in re.findall(r'uses: (\S+)', text):
            self.assertRegex(action, r'^[A-Za-z0-9_./-]+@[a-f0-9]{40}$')

    def test_oidc_is_the_only_write_permission_and_no_release_command_is_present(self):
        text = WORKFLOW.read_text()
        self.assertIn('permissions:\n  contents: read\n  id-token: write\n', text)
        self.assertNotRegex(text, r'(?m)^\s+(?:contents|actions|issues|packages): write$')
        self.assertNotIn('environment:', text)
        for forbidden in ('prisma deploy', 'migrate deploy', 'cloud-deploy-action', 'wrangler deploy', 'PRISMA_SERVICE_TOKEN:'):
            self.assertNotIn(forbidden, text)

    def test_runtime_matches_the_pinned_platform_cli(self):
        text = WORKFLOW.read_text()
        self.assertIn("node-version: '22'", text)
        self.assertIn("bun-version: '1.3.13'", text)
        self.assertIn('--ignore-scripts --no-audit --no-fund --save-exact prisma@8.0.0-rc.40', text)
        self.assertIn('node_modules/prisma/dist/prisma.js', text)


if __name__ == '__main__':
    unittest.main()
