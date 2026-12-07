import os
import pathlib
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import apk_release as release

class ReleaseTests(unittest.TestCase):
    def test_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            p=pathlib.Path(directory)/"file"
            p.write_bytes(b"abc")
            self.assertEqual(release.digest(p),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    def test_origin_rejects_redirect_hosts_and_http(self):
        for url in ["http://tando-apk-release.example.workers.dev",
                    "https://evil.example","https://tando-apk-release.example.workers.dev.evil.example",
                    "https://tando-apk-release.example.workers.dev/path"]:
            with patch.dict(os.environ,{"TANDO_APK_RELEASE_URL":url}):
                with self.assertRaises(RuntimeError):
                    release.origin()
        with patch.dict(os.environ,{"TANDO_APK_RELEASE_URL":"https://tando-apk-release.example.workers.dev"}):
            self.assertEqual(release.origin(),"tando-apk-release.example.workers.dev")
    def test_api_origin_required_for_publish(self):
        for value in ["", "http://api.example.invalid", "https://user@api.example.invalid",
                      "https://api.example.invalid/path", "https://api.example.invalid?x=1",
                      "https://api.example.invalid:8443", "https://a..example.invalid",
                      "https://127.0.0.1", "https://192.0.2.1", "https://[::1]",
                      "https://2130706433", "https://0x7f.0.0.0x1",
                      "https://a.-bad.example", "https://a.bad-.example",
                      "https://localhost", "https://"+("a"*64)+".example.invalid"]:
            with patch.dict(os.environ,{"TANDO_API_ORIGIN":value}):
                with self.assertRaisesRegex(RuntimeError,"TANDO_API_ORIGIN"):
                    release.api_origin()
        with patch.dict(os.environ,{"TANDO_API_ORIGIN":"https://api.example.invalid/"}):
            self.assertEqual(release.api_origin(),"https://api.example.invalid")

    def test_release_gate_fails_before_network(self):
        base={"CHANNEL":"admin","OPERATION":"publish","GITHUB_REF":"refs/heads/main",
              "GITHUB_EVENT_NAME":"workflow_dispatch","GITHUB_REPOSITORY":"doduytan750-arch/tando",
              "GITHUB_ACTOR_ID":"42","GITHUB_RUN_ATTEMPT":"1","CONFIRM":"PUBLISH-admin","PUBLISH_ENABLED":"false"}
        with patch.dict(os.environ,base,clear=True):
            with self.assertRaisesRegex(RuntimeError,"disabled"):
                release.main()
        with patch.dict(os.environ,{**base,"CONFIRM":"PUBLISH-customer"},clear=True):
            with self.assertRaisesRegex(RuntimeError,"confirmation"):
                release.main()

    def test_each_production_mutation_rechecks_main(self):
        with tempfile.TemporaryDirectory() as directory:
            apk = pathlib.Path(directory) / "test.apk"
            apk.write_bytes(b"apk")
            cases = [
                ("PUT", "/internal/v1/admin/signing", {"payload": {"key": "test"}}),
                ("PUT", "/internal/v1/admin/releases/1/apk", {"upload": apk, "sha": "a"*64}),
                ("POST", "/internal/v1/admin/releases/1/promote", {"payload": {"versionCode": 1}}),
            ]
            with patch.dict(os.environ, {"GITHUB_SHA":"a"*40, "GH_TOKEN":"test"}), \
                    patch.object(release, "token", return_value="test"), \
                    patch.object(release, "require_current_actor") as actor_check, \
                    patch.object(release, "origin", return_value="example.invalid"):
                for method, path, kwargs in cases:
                    with self.subTest(path=path), \
                            patch.object(release.subprocess, "run", return_value=SimpleNamespace(stdout="b"*40+"\n")) as gh, \
                            patch.object(release.http.client, "HTTPSConnection") as connection:
                        with self.assertRaisesRegex(RuntimeError, "main advanced"):
                            release.request(method, path, **kwargs)
                        gh.assert_called_once()
                        actor_check.assert_called()
                        connection.return_value.request.assert_not_called()
                with patch.object(release.subprocess, "run", side_effect=release.subprocess.CalledProcessError(1, ["gh"])), \
                        patch.object(release.http.client, "HTTPSConnection") as connection:
                    with self.assertRaises(release.subprocess.CalledProcessError):
                        release.request("POST", cases[-1][1], **cases[-1][2])
                    connection.return_value.request.assert_not_called()

    def test_main_check_accepts_exact_sha(self):
        with patch.dict(os.environ, {"GITHUB_SHA":"a"*40, "GH_TOKEN":"test"}), \
                patch.object(release.subprocess, "run", return_value=SimpleNamespace(stdout="a"*40+"\n")) as gh:
            release.require_current_main()
            self.assertIn("repos/doduytan750-arch/tando/git/ref/heads/main", gh.call_args.args[0])


    def test_revoked_actor_blocks_each_sensitive_request(self):
        import check_release_approval as approval
        with tempfile.TemporaryDirectory() as directory:
            apk = pathlib.Path(directory) / "test.apk"
            apk.write_bytes(b"apk")
            cases = [
                ("GET", "/internal/v1/admin/signing", {}),
                ("PUT", "/internal/v1/admin/signing", {"payload": {"key": "test"}}),
                ("PUT", "/internal/v1/admin/releases/1/apk", {"upload": apk, "sha": "a"*64}),
                ("POST", "/internal/v1/admin/releases/1/promote", {"payload": {"versionCode": 1}}),
            ]
            env = {"GITHUB_REPOSITORY": approval.REPO, "GITHUB_REF": "refs/heads/main",
                   "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_RUN_ATTEMPT": "1",
                   "GITHUB_ACTOR": "trusted-user", "GITHUB_ACTOR_ID": "42"}
            allowed = {"permission": "write", "user": {"id": 42, "type": "User"}}
            for denied in ("read", "none", "triage"):
                with self.subTest(permission=denied), patch.dict(os.environ, env, clear=True), \
                        patch.object(release, "token", return_value="test"), \
                        patch.object(release, "origin", return_value="example.invalid"), \
                        patch.object(approval, "api", side_effect=[
                            allowed, *[dict(allowed, permission=denied) for _ in cases]]) as api, \
                        patch.object(release, "require_current_main") as main_check, \
                        patch.object(release.http.client, "HTTPSConnection") as connection:
                    # The initial permission check succeeds; later requests must not reuse it.
                    approval.require_current_actor()
                    for method, path, kwargs in cases:
                        with self.assertRaisesRegex(RuntimeError, "write or admin"):
                            release.request(method, path, **kwargs)
                    self.assertEqual(api.call_count, 1 + len(cases))
                    main_check.assert_not_called()
                    connection.return_value.request.assert_not_called()

    def test_permission_api_failure_blocks_mutation(self):
        import check_release_approval as approval
        env = {"GITHUB_REPOSITORY": approval.REPO, "GITHUB_REF": "refs/heads/main",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_RUN_ATTEMPT": "1",
               "GITHUB_ACTOR": "trusted-user", "GITHUB_ACTOR_ID": "42"}
        with patch.dict(os.environ, env, clear=True), \
                patch.object(release, "token", return_value="test"), \
                patch.object(release, "origin", return_value="example.invalid"), \
                patch.object(approval, "api", side_effect=release.subprocess.CalledProcessError(1, ["gh"])), \
                patch.object(release.http.client, "HTTPSConnection") as connection:
            with self.assertRaises(release.subprocess.CalledProcessError):
                release.request("POST", "/internal/v1/admin/releases/1/promote", payload={})
            connection.return_value.request.assert_not_called()

    def test_current_writer_and_main_checked_before_request(self):
        import check_release_approval as approval
        env = {"GITHUB_REPOSITORY": approval.REPO, "GITHUB_REF": "refs/heads/main",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_RUN_ATTEMPT": "1",
               "GITHUB_ACTOR": "trusted-user", "GITHUB_ACTOR_ID": "42"}
        with patch.dict(os.environ, env, clear=True), \
                patch.object(release, "token", return_value="test"), \
                patch.object(release, "origin", return_value="example.invalid"), \
                patch.object(approval, "api", return_value={"permission": "write", "user": {"id": 42, "type": "User"}}) as api, \
                patch.object(release, "require_current_main") as main_check, \
                patch.object(release.http.client, "HTTPSConnection") as connection:
            connection.return_value.getresponse.return_value.status = 200
            connection.return_value.getresponse.return_value.read.return_value = b'{}'
            release.request("POST", "/internal/v1/admin/releases/1/promote", payload={})
            api.assert_called_once_with(f"repos/{approval.REPO}/collaborators/trusted-user/permission")
            main_check.assert_called_once()
            connection.return_value.request.assert_called_once()


    def test_verify_does_not_require_mutation_gates_or_generate_keys(self):
        env = {"CHANNEL":"admin","OPERATION":"verify","GITHUB_REF":"refs/heads/main",
               "GITHUB_EVENT_NAME":"workflow_dispatch","GITHUB_REPOSITORY":"doduytan750-arch/tando",
               "GITHUB_ACTOR_ID":"42","GITHUB_RUN_ATTEMPT":"1","CONFIRM":"VERIFY-admin",
               "BOOTSTRAP_ENABLED":"false","PUBLISH_ENABLED":"false"}
        with patch.dict(os.environ,env,clear=True), patch.object(release,"origin"), \
                patch.object(release,"verify_production") as check, \
                patch.object(release,"bootstrap") as bootstrap, patch.object(release,"publish") as publish:
            release.main()
            check.assert_called_once()
            bootstrap.assert_not_called()
            publish.assert_not_called()

    def test_verification_error_never_echoes_untrusted_response(self):
        with patch.object(release,"token",return_value="mock"), patch.object(release,"origin",return_value="example.invalid"), \
                patch.object(release,"require_current_release_access"), \
                patch.object(release.http.client,"HTTPSConnection") as conn:
            response = conn.return_value.getresponse.return_value
            response.status = 401
            for body, expected in ((b'{"stage":"claim_sub"}',"claim_sub"),(b'{"stage":"jwks_snapshot_expired"}',"jwks_snapshot_expired"),(b'{"stage":"arbitrary-secret"}',"unknown")):
                response.read.return_value = body
                with self.assertRaisesRegex(RuntimeError,"^OIDC rejected by Worker: "+expected+"$"):
                    release.request("GET","/internal/v1/verify")

    def test_conflicting_or_invalid_gates_block_mutations(self):
        base = {"CHANNEL":"admin","GITHUB_REF":"refs/heads/main","GITHUB_EVENT_NAME":"workflow_dispatch",
                "GITHUB_REPOSITORY":"doduytan750-arch/tando","GITHUB_ACTOR_ID":"42","GITHUB_RUN_ATTEMPT":"1"}
        for op in ("bootstrap","publish"):
            enabled, disabled = ("BOOTSTRAP_ENABLED","PUBLISH_ENABLED") if op=="bootstrap" else ("PUBLISH_ENABLED","BOOTSTRAP_ENABLED")
            env = dict(base, OPERATION=op, CONFIRM=op.upper()+"-admin")
            for bad in ("true","invalid",""):
                with patch.dict(os.environ,{**env,enabled:"true",disabled:bad},clear=True), patch.object(release,"verify_production") as verify:
                    with self.assertRaisesRegex(RuntimeError,"conflicting GitHub gates"):
                        release.main()
                    verify.assert_not_called()
            with patch.dict(os.environ,{**env,enabled:"true",disabled:"false"},clear=True), patch.object(release,"origin"), patch.object(release,"verify_production",return_value={"bootstrapEnabled":True,"publishEnabled":True,"gatesValid":False,"signingInitialized":{"admin":True,"customer":False}}), patch.object(release,"bootstrap") as bootstrap, patch.object(release,"publish") as publish:
                with self.assertRaisesRegex(RuntimeError,"Worker production gates invalid or conflicting"):
                    release.main()
                bootstrap.assert_not_called()
                publish.assert_not_called()


class TestScopedFirstCustomerRelease(unittest.TestCase):
    def test_admin_publish_blocked_before_build_when_customer_scope_only(self):
        env = {"CHANNEL":"admin","OPERATION":"publish","GITHUB_REF":"refs/heads/main",
               "GITHUB_EVENT_NAME":"workflow_dispatch","GITHUB_REPOSITORY":"doduytan750-arch/tando",
               "GITHUB_ACTOR_ID":"42","GITHUB_RUN_ATTEMPT":"1","CONFIRM":"PUBLISH-admin",
               "PUBLISH_ENABLED":"true","BOOTSTRAP_ENABLED":"false"}
        result = {"gatesValid": True, "bootstrapEnabled": False, "publishEnabled": True,
                  "publishChannels":{"admin":False,"customer":True},
                  "signingInitialized":{"admin":True,"customer":True}}
        with patch.dict(os.environ,env,clear=True), patch.object(release,"origin"), \
                patch.object(release,"verify_production",return_value=result), \
                patch.object(release,"publish") as publishing:
            with self.assertRaisesRegex(RuntimeError,"channel scope"):
                release.main()
            publishing.assert_not_called()


class TestDurableSignerRecovery(unittest.TestCase):
    def test_resigner_uses_only_existing_key_and_no_password_arguments(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            original = root / "gradle-signed.apk"
            original.write_bytes(b"gradle signed")
            key = root / "restored.p12"
            key.write_bytes(b"test only, not a real keystore")
            password = "secret-restored-password"
            with patch.dict(os.environ, {
                "GH_TOKEN": "github-secret", "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "oidc-secret",
                "ACTIONS_ID_TOKEN_REQUEST_URL": "https://example.invalid",
                "TANDO_SIGNING_PASSWORD": "other-signing-secret"}, clear=True), \
                patch.object(release, "build_tools", return_value=root), \
                patch.object(release.subprocess, "run") as run:
                def sign(argv, **kwargs):
                    pathlib.Path(argv[argv.index("--out") + 1]).write_bytes(b"approved APK")
                run.side_effect = sign
                signed = release.sign_with_durable_key(original, key, password, root)
                argv, kwargs = run.call_args.args[0], run.call_args.kwargs
                self.assertEqual(argv[:2], [str(root / "apksigner"), "sign"])
                self.assertEqual(argv[argv.index("--ks") + 1], str(key))
                self.assertEqual(argv[argv.index("--ks-type") + 1], "PKCS12")
                self.assertEqual(argv[argv.index("--ks-key-alias") + 1], "tando")
                self.assertEqual(argv[argv.index("--ks-pass") + 1], "env:TANDO_APKSIGN_PASSWORD")
                self.assertEqual(argv[argv.index("--key-pass") + 1], "env:TANDO_APKSIGN_PASSWORD")
                self.assertEqual(argv[argv.index("--debuggable-apk-permitted") + 1], "false")
                self.assertEqual(argv[-1], str(original))
                self.assertNotIn(password, " ".join(argv))
                self.assertEqual(kwargs["env"]["TANDO_APKSIGN_PASSWORD"], password)
                for name in ("GH_TOKEN", "GITHUB_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
                             "ACTIONS_ID_TOKEN_REQUEST_URL", "TANDO_SIGNING_PASSWORD"):
                    self.assertNotIn(name, kwargs["env"])
                self.assertEqual(kwargs["stderr"], release.subprocess.DEVNULL)
                self.assertEqual(kwargs["stdout"], release.subprocess.DEVNULL)
                self.assertTrue(kwargs["check"])
                self.assertNotEqual(signed, original)
                self.assertEqual(signed.read_bytes(), b"approved APK")
                self.assertEqual(original.read_bytes(), b"gradle signed")

    def test_resigner_refuses_missing_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            original = root / "gradle.apk"
            original.write_bytes(b"apk")
            with patch.object(release, "build_tools", return_value=root), \
                 patch.object(release.subprocess, "run"):
                with self.assertRaisesRegex(RuntimeError, "final-signed APK missing"):
                    release.sign_with_durable_key(original, root / "key.p12", "secret", root)

    def test_release_apk_must_not_be_debuggable(self):
        with patch.object(release, "build_tools", return_value=pathlib.Path("/mock/sdk")), \
             patch.object(release.subprocess, "check_output", return_value=(
                 "package: name='vn.tando.order' versionCode='1' versionName='1.0.0'\n"
                 "sdkVersion:'23'\napplication-debuggable\n")) as checker:
            with self.assertRaisesRegex(RuntimeError, "not be debuggable"):
                release.verify_apk(pathlib.Path("/tmp/app.apk"), "customer", "1.0.0", 1, "a"*64)
            checker.assert_called_once()

    def test_second_signer_mismatch_blocks_all_r2_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            apk = root / "build/app/outputs/flutter-apk/app-customer-release.apk"
            apk.parent.mkdir(parents=True)
            apk.write_bytes(b"gradle signed")
            signed = root / "signed.apk"
            signed.write_bytes(b"durable signed")
            with patch.dict(os.environ, {"MIN_SUPPORTED_VERSION_CODE": "1",
                                         "RELEASE_NOTES": "Customer OTP"}, clear=True), \
                 patch.object(release, "ROOT", root), \
                 patch.object(release, "api_origin", return_value="https://api.example.invalid"), \
                 patch.object(release, "restore", return_value=(root/"key.p12", "password", "a"*64)), \
                 patch.object(release, "version", return_value=("1.0.0", 1)), \
                 patch.object(release.subprocess, "run"), \
                 patch.object(release, "verify_apk", side_effect=[
                     RuntimeError("APK signer mismatch"), RuntimeError("APK signer mismatch")]) as verify, \
                 patch.object(release, "sign_with_durable_key", return_value=signed) as resign, \
                 patch.object(release, "request") as request:
                with self.assertRaisesRegex(RuntimeError, "^APK signer mismatch$"):
                    release.publish("customer", root)
                self.assertEqual(verify.call_count, 2)
                resign.assert_called_once()
                request.assert_not_called()

    def test_package_mismatch_cannot_be_resigned(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            apk = root / "build/app/outputs/flutter-apk/app-customer-release.apk"
            apk.parent.mkdir(parents=True)
            apk.write_bytes(b"wrong package")
            with patch.dict(os.environ, {"MIN_SUPPORTED_VERSION_CODE": "1",
                                         "RELEASE_NOTES": "Customer OTP"}, clear=True), \
                 patch.object(release, "ROOT", root), \
                 patch.object(release, "api_origin", return_value="https://api.example.invalid"), \
                 patch.object(release, "restore", return_value=(root/"key.p12", "password", "a"*64)), \
                 patch.object(release, "version", return_value=("1.0.0", 1)), \
                 patch.object(release.subprocess, "run"), \
                 patch.object(release, "verify_apk", side_effect=RuntimeError("APK package/version mismatch")), \
                 patch.object(release, "sign_with_durable_key") as resign, \
                 patch.object(release, "request") as request:
                with self.assertRaisesRegex(RuntimeError, "APK package/version mismatch"):
                    release.publish("customer", root)
                resign.assert_not_called()
                request.assert_not_called()


class TestAdminIssueRelease(unittest.TestCase):
    def test_audience_comes_from_validated_issue_channel(self):
        for event, channel, audience in (("workflow_dispatch",None,release.AUDIENCE),
                                          ("issue_comment","customer",release.AUDIENCE),
                                          ("issue_comment","admin",release.ADMIN_ISSUE_AUDIENCE)):
            with self.subTest(event=event,channel=channel), patch.dict(os.environ,{
                "GITHUB_EVENT_NAME":event,"ACTIONS_ID_TOKEN_REQUEST_URL":"https://example.invalid/token?x=1",
                "ACTIONS_ID_TOKEN_REQUEST_TOKEN":"test-only"},clear=True), \
                patch.object(release,"issue_channel",return_value=channel) as validate, \
                patch.object(release.urllib.request,"urlopen") as urlopen:
                response=urlopen.return_value.__enter__.return_value
                response.read.return_value=b'{"value":"test-token"}'
                self.assertEqual(release.token(),"test-token")
                url=urlopen.call_args.args[0].full_url
                self.assertEqual(release.urllib.parse.parse_qs(release.urllib.parse.urlsplit(url).query)["audience"],[audience])
                if event=="workflow_dispatch":
                    validate.assert_not_called()
                else:
                    validate.assert_called_once()

    def test_admin_issue_publish_accepts_next_version_and_requires_matching_command(self):
        with tempfile.TemporaryDirectory() as root:
            env={"CHANNEL":"admin","OPERATION":"publish","CONFIRM":"PUBLISH-admin",
                 "GITHUB_EVENT_NAME":"issue_comment","GITHUB_REPOSITORY":"doduytan750-arch/tando",
                 "GITHUB_REF":"refs/heads/main","GITHUB_ACTOR_ID":"362975011","GITHUB_RUN_ATTEMPT":"1",
                 "PUBLISH_ENABLED":"true","BOOTSTRAP_ENABLED":"false","MIN_SUPPORTED_VERSION_CODE":"1",
                 "RUNNER_TEMP":root}
            status={"gatesValid":True,"bootstrapEnabled":False,"publishEnabled":True,
                    "publishChannels":{"admin":True,"customer":False},
                    "signingInitialized":{"admin":True,"customer":True}}
            with patch.dict(os.environ,env,clear=True), patch.object(release,"origin"), \
                 patch.object(release,"verify_production",return_value=status) as verify, \
                 patch.object(release,"publish") as publish:
                with patch.object(release,"issue_channel",return_value="customer"):
                    with self.assertRaisesRegex(RuntimeError,"channel/operation mismatch"):
                        release.main()
                verify.assert_not_called()
                publish.assert_not_called()
                with patch.object(release,"issue_channel",return_value="admin"), \
                     patch.object(release,"version",return_value=("0.1.1",2)):
                    release.main()
                publish.assert_called_once()
                self.assertEqual(publish.call_args.args[0],"admin")


class TestPlayHandoff(unittest.TestCase):
    def test_prepare_exports_only_verified_bundle_and_public_receipt(self):
        import json
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            play=root/"verified.aab"
            play.write_bytes(b"verified signed bundle")
            with patch.dict(os.environ,{"GITHUB_SHA":"b"*40},clear=True), \
                 patch.object(release,"ROOT",root), \
                 patch.object(release,"api_origin",return_value="https://api.example.invalid"), \
                 patch.object(release,"version",return_value=("0.1.14",16)), \
                 patch.object(release,"restore",return_value=(root/"key.p12","password","a"*64)), \
                 patch.object(release.subprocess,"run"), \
                 patch.object(release,"play_bundle",return_value=play), \
                 patch.object(release,"verify_production",return_value={"gatesValid":True,"publishEnabled":True,
                                 "bootstrapEnabled":False,"publishChannels":{"customer":True},
                                 "signingInitialized":{"customer":True}}) as check, \
                 patch.object(release,"request") as request:
                release.prepare_play(root)
                check.assert_called_once()
                request.assert_not_called()
                output=root/"build/play-release"
                self.assertEqual({p.name for p in output.iterdir()},{"tando-order-play.aab","receipt.json"})
                self.assertEqual((output/"tando-order-play.aab").read_bytes(),play.read_bytes())
                self.assertEqual(json.loads((output/"receipt.json").read_text()),{
                    "packageName":"vn.tando.order","versionName":"0.1.14","versionCode":17,
                    "signerSha256":"a"*64,"sha256":release.digest(play),"sourceSha":"b"*40})

    def test_failed_play_verification_creates_no_handoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            with patch.object(release,"ROOT",root), \
                 patch.object(release,"api_origin",return_value="https://api.example.invalid"), \
                 patch.object(release,"version",return_value=("0.1.14",16)), \
                 patch.object(release,"restore",return_value=(root/"key.p12","password","a"*64)), \
                 patch.object(release.subprocess,"run"), \
                 patch.object(release,"play_bundle",side_effect=RuntimeError("verification failed")), \
                 patch.object(release,"request") as request:
                with self.assertRaisesRegex(RuntimeError,"verification failed"):
                    release.prepare_play(root)
                self.assertFalse((root/"build/play-release").exists())
                request.assert_not_called()

    def test_revoked_worker_publish_gate_blocks_play_handoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            play=root/"verified.aab"
            play.write_bytes(b"verified signed bundle")
            status={"gatesValid":True,"publishEnabled":True,
                                 "bootstrapEnabled":False,"publishChannels":{"customer":True},
                                 "signingInitialized":{"customer":True}}
            for change in ({"publishEnabled":False},{"bootstrapEnabled":True},
                           {"gatesValid":False},{"publishChannels":{"customer":False}},
                           {"signingInitialized":{"customer":False}}):
                with self.subTest(change=change), \
                     patch.object(release,"ROOT",root), \
                     patch.object(release,"api_origin",return_value="https://api.example.invalid"), \
                     patch.object(release,"version",return_value=("0.1.14",16)), \
                     patch.object(release,"restore",return_value=(root/"key.p12","password","a"*64)), \
                     patch.object(release.subprocess,"run"), \
                     patch.object(release,"play_bundle",return_value=play), \
                     patch.object(release,"verify_production",return_value={**status,**change}), \
                     patch.object(release,"request") as request:
                    with self.assertRaisesRegex(RuntimeError,"Worker publish gate"):
                        release.prepare_play(root)
                    self.assertFalse((root/"build/play-release").exists())
                    request.assert_not_called()

    def test_play_phase_is_customer_publish_only_and_never_promotes(self):
        with tempfile.TemporaryDirectory() as tmp:
            env={"CHANNEL":"customer","OPERATION":"publish","CONFIRM":"PUBLISH-customer",
                 "RELEASE_PHASE":"play","GITHUB_EVENT_NAME":"workflow_dispatch",
                 "GITHUB_REPOSITORY":"doduytan750-arch/tando","GITHUB_REF":"refs/heads/main",
                 "GITHUB_ACTOR_ID":"42","GITHUB_RUN_ATTEMPT":"1","PUBLISH_ENABLED":"true",
                 "BOOTSTRAP_ENABLED":"false","RUNNER_TEMP":tmp}
            status={"gatesValid":True,"bootstrapEnabled":False,"publishEnabled":True,
                    "publishChannels":{"admin":True,"customer":True},
                    "signingInitialized":{"admin":True,"customer":True}}
            with patch.dict(os.environ,env,clear=True), patch.object(release,"origin"), \
                 patch.object(release,"verify_production",return_value=status) as verify, \
                 patch.object(release,"prepare_play") as prepare, \
                 patch.object(release,"publish") as publish:
                release.main()
                prepare.assert_called_once()
                publish.assert_not_called()
                verify.reset_mock()
                with patch.dict(os.environ,{"CHANNEL":"admin","CONFIRM":"PUBLISH-admin"}):
                    with self.assertRaisesRegex(RuntimeError,"invalid release phase"):
                        release.main()
                verify.assert_not_called()
                with patch.dict(os.environ,{"RELEASE_PHASE":"apk"}):
                    release.main()
                publish.assert_called_once()
                self.assertEqual(publish.call_args.args[0], "customer")

    def test_direct_publish_rejects_play_scaffold(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            marker=root/"android/app/tando-play-build"
            marker.parent.mkdir(parents=True)
            marker.touch()
            with patch.object(release,"ROOT",root), patch.object(release,"request") as request:
                with self.assertRaisesRegex(RuntimeError,"restore direct Android scaffold"):
                    release.publish("customer",root)
                request.assert_not_called()
