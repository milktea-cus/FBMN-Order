import json
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch
from production_check import verify_public_pages, verify_live_public_pages, verify_live_api, verify_edge_proof, verify_automatic_push_preflight, request as http_request, ORIGIN, PAGE_USER_AGENT

from package_pwa import PUBLIC_FILES

SHA = "a" * 40

class ReleaseProofTests(unittest.TestCase):
    @patch("production_check.urllib.request.build_opener")
    def test_pages_smoke_headers_only_for_exact_public_host(self, build_opener):
        opener = build_opener.return_value
        response = opener.open.return_value.__enter__.return_value
        response.read.return_value = b"fixture"
        response.status = 200
        for url in (ORIGIN + "/", ORIGIN + "/api/v1/release-check"):
            http_request(url, {"X-Tando-Client": "web"})
            req = opener.open.call_args.args[0]
            self.assertEqual(req.get_header("User-agent"), PAGE_USER_AGENT)
            self.assertEqual(req.get_header("Accept-encoding"), "identity")
            self.assertEqual(req.get_header("Cache-control"), "no-cache")
            self.assertEqual(req.get_header("X-tando-client"), "web")
        for url in ("https://api.example.prisma.build/healthz", ORIGIN + ".invalid/"):
            http_request(url)
            req = opener.open.call_args.args[0]
            self.assertIsNone(req.get_header("User-agent"))
            self.assertIsNone(req.get_header("Accept-encoding"))

    @patch("production_check.request")
    def test_live_revision(self, request):
        body = b'{"status":"ok","service":"tando-api"}'
        request.return_value = (200, {"X-Tando-Revision": SHA}, body)
        verify_live_api("https://api.example.prisma.build", SHA)
        for headers in ({}, {"X-Tando-Revision": "b" * 40}):
            request.return_value = (200, headers, body)
            with self.assertRaisesRegex(RuntimeError, "revision"):
                verify_live_api("https://api.example.prisma.build", SHA)

    @patch("production_check.request")
    def test_edge_proof(self, request):
        headers = {"Cache-Control": "no-store"}
        def reply(revision=SHA, state="ready", status=200):
            request.return_value = (status, headers, json.dumps(
                {"revision": revision, "webPush": state}).encode())
        reply()
        verify_edge_proof(SHA)
        reply(state="paused")
        verify_edge_proof(SHA, "paused")
        reply()
        with self.assertRaisesRegex(RuntimeError, "state differs"):
            verify_edge_proof(SHA, "paused")
        for revision, state, status, error in [
            ("b" * 40, "ready", 200, "revision"),
            (SHA, "paused", 200, "state differs"),
            (SHA, "ready", 503, "authentication"),
        ]:
            reply(revision, state, status)
            with self.assertRaisesRegex(RuntimeError, error):
                verify_edge_proof(SHA)

    @patch("production_check.verify_edge_proof")
    def test_automatic_upload_requires_ready_before_activation(self, proof):
        verify_automatic_push_preflight({"GITHUB_EVENT_NAME": "workflow_run"}, SHA)
        proof.assert_called_once_with(SHA, "ready")
        proof.side_effect = RuntimeError("paused or unavailable")
        with self.assertRaisesRegex(RuntimeError, "paused"):
            verify_automatic_push_preflight({"GITHUB_EVENT_NAME": "workflow_run"}, SHA)
        proof.reset_mock()
        # Explicit owner-authorized recovery can repair the old edge.
        verify_automatic_push_preflight({"GITHUB_EVENT_NAME": "issue_comment"}, SHA)
        proof.assert_not_called()

class PublicLegalPageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        for name, _ in PUBLIC_FILES.values():
            source = Path(__file__).resolve().parent / "public" / name
            (self.directory / name).write_bytes(source.read_bytes())

    def test_exact_reviewed_static_pages(self):
        verify_public_pages(self.directory)
        for name, _ in PUBLIC_FILES.values():
            target = self.directory / name
            original = target.read_bytes()
            target.write_bytes(b"wrong content")
            with self.assertRaisesRegex(RuntimeError, "legal resource"):
                verify_public_pages(self.directory)
            target.write_bytes(original)

    @patch("production_check.request")
    def test_canonical_public_urls_no_login_or_stale_shell(self, request):
        def reply(url, **kwargs):
            name, mime = PUBLIC_FILES[url.removeprefix(ORIGIN)]
            return 200, {"Content-Type": mime, "Cache-Control": "no-store"}, (self.directory / name).read_bytes()
        request.side_effect = reply
        verify_live_public_pages(self.directory)
        self.assertEqual([call.args[0] for call in request.call_args_list],
                         [ORIGIN + path for path in PUBLIC_FILES])
        request.side_effect = None
        request.return_value = (200, {"Content-Type": "text/html", "Cache-Control": "no-store"}, b"login shell")
        with self.assertRaisesRegex(RuntimeError, "public legal resource differs"):
            verify_live_public_pages(self.directory)
        request.return_value = (302, {"Location": "/login"}, b"")
        with self.assertRaisesRegex(RuntimeError, "public legal resource differs"):
            verify_live_public_pages(self.directory)

if __name__ == "__main__":
    unittest.main()
