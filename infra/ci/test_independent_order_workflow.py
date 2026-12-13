import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
class IndependentOrderWorkflowTests(unittest.TestCase):
    def test_no_control_checkout_in_order_production(self):
        for name in ("ci.yml", "turso-first-schema.yml", "prepare-api-service.yml",
                     "provider-inventory.yml", "order-deploy.yml"):
            text = (ROOT / ".github/workflows" / name).read_text()
            self.assertNotIn("repository: milktea-cus/FBMN-Control", text)
            self.assertNotIn("shared-first-schema/scripts/", text)

    def test_exact_owner_commands_and_protected_execution(self):
        text = (ROOT / ".github/workflows/order-deploy.yml").read_text()
        for guard in ("github.ref == 'refs/heads/main'", "github.run_attempt == '1'",
                      "github.repository_id == '1487165614'", "github.repository_owner_id == '301684921'",
                      "github.actor_id == '301684921'", "github.event.issue.number == 2",
                      "github.event.issue.state == 'open'", "github.event.issue.pull_request == null",
                      "format('/check fbmn order {0}', github.sha)",
                      "format('/deploy fbmn order {0}', github.sha)", "environment: fbmn-instance-production",
                      "group: fbmn-first-schema", "cancel-in-progress: false"):
            self.assertIn(guard, text)
        self.assertNotIn("workflow_dispatch:", text)
        self.assertNotIn("pull_request_target:", text)
        self.assertNotIn("PRISMA_SERVICE_TOKEN:", text)
        self.assertNotIn("FBMN_PRISMA_PROVISION_TOKEN", text)
        self.assertNotIn("FBMN_GITHUB_CONFIG_TOKEN", text)
        self.assertNotIn("npm install", text)
        self.assertLess(text.index("order_deploy_policy.py"), text.index("fetchVerifiedApiArchive"))
        self.assertLess(text.index("fetchVerifiedApiArchive"), text.index('bun "$dir/order-deploy.mjs"'))

if __name__ == "__main__":
    unittest.main()
