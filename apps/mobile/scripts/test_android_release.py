import copy
import pathlib
import unittest
from unittest.mock import patch
import android_release as release

class AndroidReleaseTests(unittest.TestCase):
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

if __name__=="__main__":unittest.main()
