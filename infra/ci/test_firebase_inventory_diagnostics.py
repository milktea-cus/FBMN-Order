import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import Mock
from contextlib import redirect_stdout
from io import StringIO, BytesIO
from urllib.error import HTTPError, URLError
from http.client import RemoteDisconnected

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("fbmn_inventory_diagnostics", ROOT / "infra/instance/firebase_inventory.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class InventoryDiagnosticsTest(unittest.TestCase):
    def test_http_errors_only_report_numeric_status(self):
        for status in (401, 403, 404):
            opener = Mock()
            opener.open.side_effect = HTTPError("https://private.invalid/secret", status, "PRIVATE-CANARY", {}, BytesIO(b"PRIVATE-CANARY"))
            with self.assertRaises(module.InventoryError) as caught:
                module.read_config("fbmn-instance-production", "private-read-token", opener)
            self.assertEqual(module.diagnostic(caught.exception), {"code": "github_http_error", "httpStatus": status})

    def test_network_and_unknown_exceptions_are_redacted(self):
        opener = Mock()
        opener.open.side_effect = URLError("PRIVATE-CANARY")
        with self.assertRaises(module.InventoryError) as caught:
            module.read_config("fbmn-instance-production", "private-read-token", opener)
        self.assertEqual(module.diagnostic(caught.exception), {"code": "github_network_error"})
        for error in (ConnectionResetError("PRIVATE-CANARY"), RemoteDisconnected("PRIVATE-CANARY")):
            opener.open.side_effect = error
            with self.assertRaises(module.InventoryError) as caught:
                module.read_config("fbmn-instance-production", "private-read-token", opener)
            self.assertEqual(module.diagnostic(caught.exception), {"code": "github_network_error"})
        self.assertEqual(module.diagnostic(ValueError("PRIVATE-CANARY")), {"code": "internal_error"})
        self.assertEqual(module.diagnostic(module.InventoryError("PRIVATE-CANARY", "PRIVATE-CANARY")), {"code": "internal_error"})

    def test_missing_token_does_not_make_request(self):
        opener = Mock()
        with self.assertRaises(module.InventoryError) as caught:
            module.read_config("fbmn-instance-production", "", opener)
        self.assertEqual(module.diagnostic(caught.exception), {"code": "read_token_missing"})
        opener.open.assert_not_called()

    def test_both_environments_report_failure_without_raw_values(self):
        env = {"GITHUB_REPOSITORY": "milktea-cus/FBMN-Order", "GITHUB_REPOSITORY_ID": "1487165614",
               "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_ACTOR_ID": "301684921",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": "a" * 40,
               "FBMN_POLICY_READ_TOKEN": "PRIVATE-CANARY"}
        read = Mock(side_effect=[module.InventoryError("github_http_error", 403), ValueError("PRIVATE-CANARY")])
        output = StringIO()
        with redirect_stdout(output), self.assertRaises(module.InventoryError):
            module.main(env, read)
        result = json.loads(output.getvalue())
        self.assertEqual(read.call_count, 2)
        self.assertFalse(result["complete"])
        self.assertFalse(result["productionAuthorized"])
        self.assertEqual(result["clients"][0]["error"], {"code": "github_http_error", "httpStatus": 403})
        self.assertEqual(result["clients"][1]["error"], {"code": "internal_error"})
        self.assertNotIn("PRIVATE-CANARY", output.getvalue())
