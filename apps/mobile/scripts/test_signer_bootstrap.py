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
