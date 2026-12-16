import copy
import pathlib
import unittest
import tempfile
import json
from unittest.mock import patch
import android_release as release

class AndroidReleaseTests(unittest.TestCase):
    def test_release_api_diagnostics_do_not_expose_response(self):
        err=release.subprocess.CalledProcessError(1,["gh"],stderr="gh: sensitive-response (HTTP 404)")
        with patch.object(release,"api",side_effect=err):
            with self.assertRaisesRegex(ValueError,"^environment_policy_variable_http_404$"):
                release.release_api("repos/"+release.REPO+"/environments/fbmn-customer-play-production/variables/FBMN_RELEASE_POLICY")
            with self.assertRaisesRegex(ValueError,"^environment_branch_rules_http_404$"):
                release.release_api("repos/"+release.REPO+"/environments/fbmn-customer-play-production/deployment-branch-policies?per_page=100")
        self.assertEqual(release.diagnostic_code(ValueError("Invalid or untrusted instance field: main-only protected environment")),"environment_not_main_only")
        self.assertEqual(release.diagnostic_code(release.InventoryError("github_http_error",403)),"firebase_github_http_error_http_403")
        self.assertEqual(release.diagnostic_code(RuntimeError("private raw content"),"customer_environment"),"customer_environment_failed")

    def test_check_command_cannot_authorize_sign_or_configure(self):
        sha="a"*40
        env={"GITHUB_SHA":sha,"GITHUB_ACTOR":"milktea-cus","GITHUB_REPOSITORY":release.REPO,
             "GITHUB_REPOSITORY_ID":"1487165614","GITHUB_REPOSITORY_OWNER_ID":"301684921","GITHUB_ACTOR_ID":"301684921",
             "GITHUB_REF":"refs/heads/main","GITHUB_RUN_ATTEMPT":"1","GITHUB_EVENT_NAME":"issue_comment"}
        owner={"id":301684921,"type":"User","login":"milktea-cus"}
        event={"action":"created","repository":{"id":1487165614,"full_name":release.REPO,"default_branch":"main"},
               "issue":{"number":2,"state":"open"},"sender":owner,"comment":{"user":owner,"body":"/apk check customer-app "+sha}}
        with self.assertRaisesRegex(ValueError,"invalid_command"):
            release.plan_for(env,event)
        event["comment"]["body"]="/apk publish customer-app "+sha
        with self.assertRaisesRegex(ValueError,"invalid_command"):
            release.plan_for(env,event,inspect_only=True)

    def test_read_only_firebase_check_never_writes(self):
        p={"channel":"customer-app","firebaseEnvironment":"fbmn-customer-play-production","firebaseProject":"fbmn-order",
           "firebaseApp":"app-id","target":{"applicationId":"vn.fbmn.order"}}
        with patch.object(release,"read_config",return_value="fixture"), patch.object(release,"resources") as verify, patch.object(release,"write_config") as write:
            release.verified_firebase(p,write=False)
            verify.assert_called_once()
            write.assert_not_called()

    def test_origin_and_actual_pinned_signers(self):
        c=release.CONTRACT
        self.assertEqual(c["signerFingerprints"]["admin"],"0f0fd963464a8c92f95d112009e5005e0cd41119d4476327761e088a04d5e177")
        self.assertNotEqual(c["signerFingerprints"]["admin"],c["signerFingerprints"]["customer-upload"])
        self.assertEqual(release.https_origin(c["adminCommissioning"]["apiOrigin"]),c["adminCommissioning"]["apiOrigin"])
        for bad in ("https://tando.example.com","http://example.com","https://user@example.com","https://x.invalid","https://example.com/path"):
            with self.assertRaises(ValueError):release.https_origin(bad)
    def test_admin_distribution_keeps_independent_identity(self):
        instance=release.load_json(release.ROOT/"config/instance.json")
        platform=release.load_json(release.ROOT/"config/platform.json")
        trusted={"target":copy.deepcopy(instance),"inventory":release.inventory(instance)}
        release.verify_admin_distribution_target(instance,platform,trusted)
        old=copy.deepcopy(instance)
        for group, keys in (
            ("backend",("apiOrigin",)),
            ("cloudflare",("imageWorker","imageOrigin","releaseWorker","releaseOrigin")),
            ("admin",("signerSha256",)),
            ("connector",("origin",)),
        ):
            for key in keys:
                old[group][key]=None
        old["productionEnabled"]=False
        old["connector"]["enabled"]=False
        if not instance["productionEnabled"] and not instance["connector"]["enabled"]:
            locked={"target":old,"inventory":release.inventory(old)}
            release.verify_admin_distribution_target(instance,platform,locked)
            mixed=copy.deepcopy(locked)
            mixed["target"]["backend"]["apiOrigin"]=instance["backend"]["apiOrigin"]
            with self.assertRaises(ValueError):
                release.verify_admin_distribution_target(instance,platform,mixed)
        for group,key,value in (
            ("backend","tursoUrl","libsql://other.example.turso.io"),
            ("cloudflare","releaseBucket","another-release"),
            ("admin","signerSha256","a"*64),
            ("backend","apiOrigin","https://other.example.com"),
            ("admin","firebaseProjectId","other-firebase"),
        ):
            changed=copy.deepcopy(instance)
            changed[group][key]=value
            with self.subTest(group=group,key=key), self.assertRaises(ValueError):
                release.verify_admin_distribution_target(changed,platform,trusted)
        wrong=copy.deepcopy(trusted)
        wrong["inventory"]["turso"]["url"]="libsql://other.example.turso.io"
        with self.assertRaises(ValueError):
            release.verify_admin_distribution_target(instance,platform,wrong)

    def test_customer_distribution_policy_only_accepts_known_signers(self):
        platform=release.load_json(release.ROOT/"config/platform.json")
        customer=platform["customer"]
        self.assertNotEqual(customer["signerSha256"],customer["uploadSignerSha256"])
        self.assertEqual(customer["signerSha256"],release.CONTRACT["signerFingerprints"]["customer-app"])
        for missing in ((),("signerSha256",),("signerSha256","uploadSignerSha256")):
            old=copy.deepcopy(platform)
            for k in missing:old["customer"][k]=None
            release.verify_customer_distribution_target(platform,{"target":old,"inventory":release.customer_inventory(old)})
        wrong=copy.deepcopy(platform)
        wrong["customer"]["resolverOrigin"]="https://wrong.example.com"
        with self.assertRaises(ValueError):
            release.verify_customer_distribution_target(platform,{"target":wrong,"inventory":release.customer_inventory(wrong)})
        wrong=copy.deepcopy(platform)
        wrong["customer"]["signerSha256"]=customer["uploadSignerSha256"]
        with self.assertRaises(ValueError):
            release.verify_customer_distribution_target(wrong,{"target":wrong,"inventory":release.customer_inventory(wrong)})
    def test_release_apk_permission_contract(self):
        # aapt dump permissions format from actual APKs. Exercise the same
        # candidate verification used before and after production signing.
        for channel,package,label in (("customer-app","vn.fbmn.order","FBMN Order"),
                                      ("admin","vn.fbmn.sales","FBMN Sales")):
            badging=(f"package: name='{package}' versionCode='28' versionName='0.1.20'\n"
                     f"sdkVersion:'23'\ntargetSdkVersion:'36'\napplication-label:'{label}'\n").encode()
            expected={"INTERNET","POST_NOTIFICATIONS"}
            if channel=="customer-app":
                expected.update(("ACCESS_COARSE_LOCATION","ACCESS_FINE_LOCATION"))
            else:
                expected.add("REQUEST_INSTALL_PACKAGES")
            def verify(permissions):
                output=("\n".join(f"uses-permission: name='android.permission.{p}'" for p in sorted(permissions))).encode()
                responses=[badging,output]+([b"manifest without updater"] if channel=="customer-app" else [])
                with release.tempfile.TemporaryDirectory() as tmp:
                    apk=pathlib.Path(tmp)/"candidate.apk"
                    apk.write_bytes(b"fixture")
                    with patch.multiple(release,CHANNEL=channel,PACKAGE=package), \
                         patch.object(release,"version",return_value=("0.1.20",28)), \
                         patch.object(release,"tools",return_value=pathlib.Path("/tools")), \
                         patch.object(release,"run",side_effect=responses):
                        return release.verify_candidate(apk)
            with self.subTest(channel=channel,permissions="expected"):
                self.assertEqual(verify(expected),("0.1.20",28))
            rejected=[expected|{"ACCESS_BACKGROUND_LOCATION"}]
            if channel=="customer-app":
                rejected.extend((expected|{"REQUEST_INSTALL_PACKAGES"},
                                 expected-{"ACCESS_COARSE_LOCATION"},expected-{"ACCESS_FINE_LOCATION"}))
            else:
                rejected.extend((expected|{"ACCESS_FINE_LOCATION"},expected|{"ACCESS_COARSE_LOCATION"},
                                 expected-{"REQUEST_INSTALL_PACKAGES"}))
            for invalid in rejected:
                with self.subTest(channel=channel,permissions=invalid),self.assertRaisesRegex(ValueError,"^candidate_permissions$"):
                    verify(invalid)

    def test_customer_release_manifest(self):
        with patch.multiple(release,CHANNEL="customer-app",PACKAGE="vn.fbmn.order"):
            m=release.manifest_fields("0.1.20",28,release.CONTRACT["signerFingerprints"]["customer-app"],100,"a"*64)
            self.assertEqual(m["objectKey"],"customer-app/releases/28/fbmn-customer-app.apk")
            self.assertEqual(m["channel"],"customer-app")
            self.assertEqual(m["packageName"],"vn.fbmn.order")
    def test_public_probe_identifies_release_client(self):
        origin=release.CONTRACT["adminCommissioning"]["imageOrigin"]
        with patch.object(release.OPENER,"open") as opened:
            response=opened.return_value.__enter__.return_value
            response.status=200
            response.headers={}
            response.read.return_value=b'{"ok":true}'
            self.assertEqual(release.public_json(origin,"/health"),(200,{"ok":True},{}))
            request=opened.call_args.args[0]
            self.assertEqual(request.full_url,origin+"/health")
            self.assertEqual(request.get_header("User-agent"),"FBMN-release/1.0")
            self.assertEqual(request.get_header("Accept"),"application/json")

    def test_release_worker_identifies_client_without_relaxing_auth(self):
        origin=release.TARGETS["admin"][0]
        with patch.multiple(release,CHANNEL="admin",ORIGIN=origin), \
             patch.object(release.http.client,"HTTPSConnection") as connection, \
             patch.object(release,"oidc",return_value="test-token") as oidc:
            conn=connection.return_value
            response=conn.getresponse.return_value
            response.status=200
            response.read.return_value=b'{"ok":true}'
            self.assertEqual(release.request("GET","/internal/v1/verify","publish"),(200,{"ok":True}))
            headers=conn.request.call_args.kwargs["headers"]
            self.assertEqual(headers["User-Agent"],"FBMN-release/1.0")
            self.assertEqual(headers["Authorization"],"Bearer test-token")
            oidc.assert_called_once_with("publish")
            conn.close.assert_called_once()

    def test_artifact_exact_producer(self):
        sha="a"*40
        run={"id":123,"head_sha":sha,"event":"issue_comment","head_branch":"main","path":".github/workflows/apk-release.yml","run_attempt":1,"repository":{"id":1487165614},"head_repository":{"id":1487165614}}
        j={"name":"build","run_id":123,"head_sha":sha,"run_attempt":1,"status":"completed","conclusion":"success","steps":[{"name":"Retain exact unsigned production candidate","conclusion":"success"}]}
        a={"id":456,"name":"fbmn-android-candidate-"+sha+"-1","digest":"sha256:"+"b"*64,"size_in_bytes":10,"expired":False}
        jobs={"total_count":1,"jobs":[j]};artifacts={"total_count":1,"artifacts":[a]}
        self.assertEqual(release.artifact_identity(run,jobs,artifacts,sha,"admin",123),a)
        with self.assertRaises(ValueError):release.artifact_identity({**run,"head_sha":"c"*40},jobs,artifacts,sha,"admin",123)
        with self.assertRaises(ValueError):release.artifact_identity(run,{**jobs,"jobs":[{**j,"conclusion":"failure"}]},artifacts,sha,"admin",123)
        with self.assertRaises(ValueError):release.artifact_identity(run,jobs,{"total_count":2,"artifacts":[a,a]},sha,"admin",123)


    def test_customer_app_prepare_only_retains_signed_handoff(self):
        signer=release.CONTRACT["signerFingerprints"]["customer-app"]
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);work=root/"work";work.mkdir()
            candidate=work/"candidate.apk";candidate.write_bytes(b"unsigned")
            signed=work/"fbmn-order.apk";signed.write_bytes(b"signed")
            with patch.multiple(release,CHANNEL="customer-app",PACKAGE="vn.fbmn.order",EXPECTED_SIGNER=signer), \
                 patch.dict(release.os.environ,{"RUNNER_TEMP":str(root),"GITHUB_SHA":"a"*40}), \
                 patch.object(release,"readiness") as readiness, \
                 patch.object(release,"verify_candidate",return_value=("0.1.27",42)), \
                 patch.object(release,"request",return_value=(200,{"fixture":True})) as request, \
                 patch.object(release,"restore",return_value=("key","password",signer)), \
                 patch.object(release,"sign",return_value=signed), \
                 patch.object(release,"verify_signed") as verify,patch.object(release,"recheck"):
                release.prepare(work,candidate)
                request.assert_called_once_with("GET","/internal/v1/customer-app/releases/42/signing","prepare",headers={"X-Candidate-SHA256":release.digest(candidate)})
                verify.assert_called_once_with(signed,signer)
                self.assertEqual(readiness.call_count,2)
                artifact=root/"fbmn-signed-output"
                self.assertEqual((artifact/"fbmn-order.apk").read_bytes(),b"signed")
                receipt=json.loads((artifact/"receipt.json").read_text())
                self.assertEqual(receipt["published"],False)
                self.assertEqual(receipt["versionCode"],42)
                self.assertEqual(receipt["signerSha256"],signer)

if __name__=="__main__":unittest.main()
