import copy
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

from order_pages_policy import ROOT, PROJECT_ID, PROJECT, ORIGIN, API_ORIGIN, authorize
from order_pages_release import (EDGE, EXPECTED, PROVIDER_URL, CLOUDFLARE_API, provider,
                                 credential_diagnostic, error_codes, project_env,
                                 prepare_project, verify_canonical, compatible, live_backend)
from order_pages_artifact import producer_attempt, unpack, sha256, UPLOAD_STEP

sys.path.insert(0, str(ROOT / "infra/ci"))
from test_release_policy import FakeGithub, HEAD
from manifest import load_json

class PagesPolicyTests(unittest.TestCase):
    def setUp(self):
        self.get = FakeGithub(load_json(ROOT / "config/instance.json"), load_json(ROOT / "config/platform.json"))
        self.env = {"GITHUB_SHA": HEAD, "GITHUB_ACTOR": "owner", "GITHUB_ACTOR_ID": "301684921",
                    "GITHUB_REPOSITORY": "milktea-cus/FBMN-Order", "GITHUB_REPOSITORY_ID": "1487165614",
                    "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_REF": "refs/heads/main",
                    "GITHUB_RUN_ATTEMPT": "1", "GITHUB_EVENT_NAME": "issue_comment"}
        owner = {"id": 301684921, "type": "User", "login": "owner"}
        self.event = {"action": "created", "repository": {"id": 1487165614,
                      "full_name": "milktea-cus/FBMN-Order", "default_branch": "main"},
                      "issue": {"number": 2, "state": "open"},
                      "comment": {"user": owner, "body": "/deploy web production " + HEAD},
                      "sender": copy.deepcopy(owner)}

    def test_reviewed_main_and_original_disabled_global_flag(self):
        self.assertFalse(load_json(ROOT / "config/instance.json")["productionEnabled"])
        self.assertEqual(authorize(self.env, self.event, self.get)["projectId"], PROJECT_ID)
        self.get.ci = "failure"
        with self.assertRaises(ValueError):
            authorize(self.env, self.event, self.get)

    def test_no_preview_or_unauthorized_command(self):
        for changes in ({"GITHUB_REF": "refs/heads/preview"}, {"GITHUB_ACTOR_ID": "42"},
                        {"GITHUB_RUN_ATTEMPT": "2"}, {"GITHUB_EVENT_NAME": "workflow_run"}):
            with self.assertRaises(ValueError):
                authorize({**self.env, **changes}, self.event, self.get)
        self.event["comment"]["body"] += " preview"
        with self.assertRaises(ValueError):
            authorize(self.env, self.event, self.get)
        self.assertEqual(self.get.calls, [])

def fixture(with_edge=False):
    env = {k: {"type": "plain_text", "value": v} for k,v in EXPECTED.items()}
    if with_edge:
        env[EDGE] = {"type": "secret_text", "value": ""}
    return {"id": PROJECT_ID, "name": PROJECT, "subdomain": ORIGIN.removeprefix("https://"),
            "production_branch": "main", "source": None, "canonical_deployment": None,
            "deployment_configs": {"production": {"fail_open": False, "env_vars": env},
                                   "preview": {"env_vars": {}}}}

class ProviderTests(unittest.TestCase):
    def test_provider_permission_diagnostic_reports_method_status_and_codes_only(self):
        token = "cfut_fixture_secret"
        raw = json.dumps({"success":False,"errors":[{"code":9109,"message":token},
                                                    {"code":"secret","message":"private"}]}).encode()
        for method, status in (("GET",401),("PATCH",403)):
            read = Mock(return_value=(status,raw))
            diag = Mock()
            output = io.StringIO()
            with redirect_stdout(output), self.assertRaisesRegex(ValueError,"pages_cloudflare_permission"):
                provider(token,method,read=read,diagnose=diag)
            read.assert_called_once_with(PROVIDER_URL,token,method,None)
            diag.assert_called_once_with(token)
            self.assertIn(f"{method}: HTTP {status}; codes=9109",output.getvalue())
            self.assertNotIn(token,output.getvalue())
            self.assertNotIn("private",output.getvalue())

    def test_verification_reads_only_issuer_and_never_logs_token_or_token_id(self):
        token = "cfut_fixture_secret"
        raw = json.dumps({"success":True,"result":{"status":"active","id":token}}).encode()
        read = Mock(return_value=(200,raw))
        output = io.StringIO()
        with redirect_stdout(output):
            credential_diagnostic(token,read)
        read.assert_called_once_with(CLOUDFLARE_API+"/user/tokens/verify",token)
        self.assertIn("HTTP 200; status=active",output.getvalue())
        self.assertNotIn(token,output.getvalue())
        self.assertEqual(error_codes(b"<html>private error</html>"),"none")

    def test_project_success_does_not_require_token_verification(self):
        read = Mock(return_value=(200,json.dumps({"success":True,"result":fixture()}).encode()))
        diag = Mock()
        with redirect_stdout(io.StringIO()):
            self.assertEqual(provider("token",read=read,diagnose=diag),fixture())
        diag.assert_not_called()

    def test_only_existing_production_target(self):
        for key,value in (("id","other"),("production_branch","dev"),("source",{}),("name","tando-web")):
            with self.assertRaises(ValueError):
                project_env({**fixture(), key:value})
        self.assertEqual(set(project_env(fixture())), set(EXPECTED))

    def test_first_binding_uses_existing_edge_secret_only(self):
        before, after = fixture(), fixture(True)
        read = Mock(side_effect=[before, after, after])
        guard = Mock()
        prepare_project("token", "f"*64, HEAD, read=read, recheck=guard)
        guard.assert_called_once()
        patch_args = read.call_args_list[1].args
        self.assertEqual(patch_args[:2], ("token", "PATCH"))
        self.assertEqual(patch_args[2]["deployment_configs"]["production"]["env_vars"][EDGE],
                         {"type": "secret_text", "value": "f"*64})
        existing = Mock(return_value=after)
        prepare_project("token", "f"*64, HEAD, read=existing)
        existing.assert_called_once_with("token")

    def test_canonical_production_exact_source(self):
        p = fixture(True)
        p["canonical_deployment"] = {"environment": "production", "id": "deployment",
            "deployment_trigger": {"metadata": {"branch": "main", "commit_hash": HEAD}},
            "latest_stage": {"status": "success"}}
        self.assertEqual(verify_canonical(p, HEAD), "deployment")
        with self.assertRaises(ValueError):
            verify_canonical(p, "b"*40)
        p["canonical_deployment"]["environment"] = "preview"
        with self.assertRaises(ValueError):
            verify_canonical(p, HEAD)

    def test_backend_compatibility_refuses_runtime_diff(self):
        runner = Mock(side_effect=[Mock(returncode=0),Mock(returncode=1)])
        with self.assertRaisesRegex(ValueError, "incompatible"):
            compatible(HEAD, "b"*40, run=runner)
        self.assertIn("backend/", runner.call_args.args[0])

    def test_backend_uses_exact_origin_and_existing_key(self):
        headers = {"X-Tando-Revision": HEAD}
        response = Mock(side_effect=[
            (200, headers, b'{"status":"ok","service":"tando-api"}'),
            (200, {}, b'{"status":"ready"}'),
            (200, {}, json.dumps({"revision":HEAD,"webPush":"ready"}).encode()),
            (400, {}, b'{"error":"invalid_request"}'),
        ])
        check = Mock()
        self.assertEqual(live_backend(HEAD, "f"*64, read=response, compare=check), HEAD)
        check.assert_called_once_with(HEAD, HEAD)
        self.assertEqual(response.call_args_list[2].args[0], API_ORIGIN + "/api/v1/release-check")
        self.assertEqual(response.call_args_list[2].args[1]["X-Tando-Push-Edge"], "f"*64)

class ArtifactTests(unittest.TestCase):
    def test_exact_successful_producer_and_attempt(self):
        run = {"id":1,"run_attempt":2}
        job = {"name":"customer-web","run_id":1,"head_sha":HEAD,"run_attempt":1,
               "status":"completed","conclusion":"success","steps":[{"name":UPLOAD_STEP,
               "status":"completed","conclusion":"success"}]}
        self.assertEqual(producer_attempt({"jobs":[job],"total_count":1},run,HEAD),1)
        for change in ({"conclusion":"skipped"},{"head_sha":"b"*40},{"run_attempt":3},{"steps":[]}):
            with self.assertRaises(ValueError):
                producer_attempt({"jobs":[{**job,**change}],"total_count":1},run,HEAD)

    def archive(self, name="index.html", digest=None, sha=HEAD):
        body = b"test package"
        inner = io.BytesIO()
        receipt = {"sourceSha":sha,"runId":1,"attempt":1,"assetBase":"/_tando/test/",
                   "files":{name:digest or sha256(body)}}
        with zipfile.ZipFile(inner,"w") as z:
            z.writestr("receipt.json",json.dumps(receipt))
            z.writestr("pwa/"+name,body)
        outer = io.BytesIO()
        with zipfile.ZipFile(outer,"w") as z:
            z.writestr("fbmn-pwa.zip",inner.getvalue())
        return outer.getvalue()

    @patch("order_pages_artifact.verify_package",return_value="/_tando/test/")
    def test_extract_exact_source_and_bytes(self, verify):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp)/"good"
            self.assertEqual(unpack(self.archive(),dest,HEAD,1,1),"/_tando/test/")
            self.assertEqual((dest/"index.html").read_bytes(),b"test package")
            for index,data in enumerate((self.archive("../escape"),self.archive(digest="0"*64),
                                         self.archive(sha="b"*40))):
                with self.assertRaises(ValueError):
                    unpack(data,Path(tmp)/str(index),HEAD,1,1)
            self.assertFalse((Path(tmp)/"escape").exists())
