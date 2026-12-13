import copy
import importlib.util
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[3]
spec=importlib.util.spec_from_file_location("signer_bootstrap",pathlib.Path(__file__).with_name("signer_bootstrap.py"))
runner=importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
class SignerBootstrapTest(unittest.TestCase):
    def test_target_contract_matches_runner(self):
        c=json.loads((ROOT/"infra/apk-release/signing-contract.json").read_text())
        self.assertEqual(set(c["targets"]),set(runner.TARGETS))
        for role,t in c["targets"].items():
            self.assertEqual(runner.TARGETS[role][0],t["origin"])
            self.assertTrue(t["origin"].startswith("https://"))
            self.assertEqual(runner.TARGETS[role][1],"fbmn-"+role)
    def test_customer_app_accepts_only_exact_commissioned_instance(self):
        instance=runner.load_json(ROOT/"config/instance.json")
        platform=runner.load_json(ROOT/"config/platform.json")
        contract=runner.load_json(ROOT/"infra/apk-release/signing-contract.json")
        sha="a"*40
        actor={"id":301684921,"login":"milktea-cus","type":"User"}
        env={"GITHUB_SHA":sha,"GITHUB_ACTOR":actor["login"],"GITHUB_REPOSITORY":runner.REPO,
             "GITHUB_REPOSITORY_ID":"1487165614","GITHUB_REPOSITORY_OWNER_ID":"301684921",
             "GITHUB_ACTOR_ID":"301684921","GITHUB_REF":"refs/heads/main","GITHUB_RUN_ATTEMPT":"1",
             "GITHUB_EVENT_NAME":"issue_comment"}
        event={"action":"created","issue":{"number":2,"state":"open"},"sender":actor,
               "comment":{"body":"/apk bootstrap customer-app "+sha,"user":actor},
               "repository":{"id":1487165614,"full_name":runner.REPO,"default_branch":"main"}}
        prior=copy.deepcopy(instance)
        for group, keys in (("backend",("apiOrigin",)),("cloudflare",("imageWorker","imageOrigin","releaseWorker","releaseOrigin")),("admin",("signerSha256",)),("connector",("origin",))):
            for key in keys:
                prior[group][key]=None
        trusted={"target":prior,"inventory":runner.inventory(prior)}
        with patch.object(runner,"verify_environment",return_value=trusted),patch.object(runner,"verify_reviewed_main"):
            with self.assertRaisesRegex(ValueError,"customer_app_signer_already_pinned"):
                runner.authorize(env,event)
        platform["customer"]["signerSha256"]=None
        def historical_config(path):
            return copy.deepcopy({ROOT/"config/instance.json":instance,ROOT/"config/platform.json":platform,
                                  ROOT/"infra/apk-release/signing-contract.json":contract}[path])
        with patch.object(runner,"load_json",side_effect=historical_config),patch.object(runner,"verify_environment",return_value=trusted),patch.object(runner,"verify_reviewed_main") as proof:
            self.assertEqual(runner.authorize(env,event),"customer-app")
            proof.assert_called_once()
            prior["backend"]["tursoUrl"]="libsql://wrong.turso.io"
            with self.assertRaises(ValueError):
                runner.authorize(env,event)
        with patch.object(runner,"load_json",side_effect=historical_config),patch.object(runner,"verify_environment",return_value={"target":instance,"inventory":runner.inventory(instance)}),patch.object(runner,"verify_reviewed_main"):
            self.assertEqual(runner.authorize(env,event),"customer-app")
    def test_restore_real_keytool(self):
        with tempfile.TemporaryDirectory() as d:
            with patch.object(runner,"CHANNEL","customer-app"),patch.object(runner,"ALIAS","fbmn-customer-app"),patch.object(runner,"LABEL","FBMN Customer App Signing"):
                signer=runner
                state={}
                def req(method,path,mode,body=None,expected=(200,)):
                    if path=="/internal/v1/verify":
                        return 200,{"ok":True,"wrapKeysReady":True,"mode":mode,"channel":"customer-app","sourceSha":"a"*40,"signingInitialized":bool(state),"backupInitialized":bool(state)}
                    if method=="GET":
                        return (200,state) if state else (404,{"error":"signing_missing"})
                    self.assertFalse(state)
                    state.update(body)
                    return 201,{"signerSha256":state["signerSha256"]}
                with patch.object(runner,"request",side_effect=req),patch.dict(runner.os.environ,{"GITHUB_SHA":"a"*40}):
                    signer.bootstrap(pathlib.Path(d))
                    first=state["signerSha256"]
                    signer.bootstrap(pathlib.Path(d))
                    self.assertEqual(first,state["signerSha256"])
                    self.assertRegex(first,r"^[a-f0-9]{64}$")
if __name__=="__main__":unittest.main()
