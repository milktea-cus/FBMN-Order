#!/usr/bin/env python3
"""Bootstrap isolated Admin, Customer app-signing and Customer upload identities; never sign or publish an app here."""
import base64, hashlib, http.client, json, os, pathlib, re, secrets, subprocess, sys, tempfile, urllib.parse, urllib.request, urllib.error
ROOT=pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/"infra/instance"))
from release_policy import api,verify_environment,verify_reviewed_main,inventory
from manifest import load_json,validate_instance,validate_platform
REPO="milktea-cus/FBMN-Order"
HASH=re.compile(r"[a-f0-9]{64}")
SHA=re.compile(r"[a-f0-9]{40}")
CHANNEL=ORIGIN=ALIAS=LABEL=""
TARGETS={"admin": ["https://fbmn-order-admin-release.milktea-cus.workers.dev","fbmn-admin","FBMN Sales"],"customer-upload": ["https://fbmn-customer-upload-signing.milktea-cus.workers.dev","fbmn-customer-upload","FBMN Customer Upload"],"customer-app": ["https://fbmn-customer-app-signing.milktea-cus.workers.dev","fbmn-customer-app","FBMN Customer App Signing"]}
def need(ok, code):
    if not ok:
        raise ValueError(code)

def child_env():
    return {k:v for k,v in os.environ.items() if k not in
            ("GH_TOKEN","GITHUB_TOKEN","ACTIONS_ID_TOKEN_REQUEST_URL",
             "ACTIONS_ID_TOKEN_REQUEST_TOKEN","FBMN_POLICY_READ_TOKEN")}

def run(args, env=None, capture=True):
    return subprocess.run([str(x) for x in args], env=env or child_env(), check=True,
                          stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=180).stdout

def fingerprint(path,password):
    env=child_env()
    env["FBMN_KEY_PASSWORD"]=password
    cert=run(["keytool","-exportcert","-alias",ALIAS,"-keystore",path,"-storetype","PKCS12",
              "-storepass:env","FBMN_KEY_PASSWORD"],env)
    return hashlib.sha256(cert).hexdigest()

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None

OPENER=urllib.request.build_opener(NoRedirect())

def json_get(url, headers, limit=4*1024*1024):
    with OPENER.open(urllib.request.Request(url,headers=headers),timeout=30) as r:
        raw=r.read(limit+1)
        need(len(raw)<=limit,"oversized_response")
        return json.loads(raw)

def oidc(mode):
    u=urllib.parse.urlsplit(os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"])
    need(u.scheme=="https" and u.hostname and u.hostname.endswith(".actions.githubusercontent.com")
         and not u.username and not u.password and u.port is None and not u.fragment,"oidc_origin")
    query=urllib.parse.parse_qsl(u.query,keep_blank_values=True)
    query=[(k,v) for k,v in query if k!="audience"]
    query.append(("audience","fbmn-order-signer-v1:1487165614:"+CHANNEL))
    url=urllib.parse.urlunsplit((u.scheme,u.netloc,u.path,urllib.parse.urlencode(query),""))
    value=json_get(url,{"Authorization":"Bearer "+os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]},20000)["value"]
    need(isinstance(value,str) and len(value)<=11900 and re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",value),"oidc_token")
    return value

def request(method,path,mode,body=None,expected=(200,)):
    need(CHANNEL in TARGETS and ORIGIN==TARGETS[CHANNEL][0] and path in
         ("/internal/v1/verify","/internal/v1/"+CHANNEL+"/signing") and mode=="bootstrap","invalid_path")
    h={"Accept":"application/json","Accept-Encoding":"identity","User-Agent":"FBMN-signer-bootstrap/1.0","Authorization":"Bearer "+oidc(mode)}
    if body is not None:
        body=json.dumps(body,separators=(",",":")).encode()
        h.update({"Content-Type":"application/json","Content-Length":str(len(body))})
    conn=http.client.HTTPSConnection(urllib.parse.urlsplit(ORIGIN).hostname,timeout=60)
    try:
        conn.request(method,path,body=body,headers=h)
        response=conn.getresponse()
        if response.status not in expected:
            stage=""
            if response.status==401:
                try:
                    s=json.loads(response.read(4096)).get("stage")
                    if isinstance(s,str) and re.fullmatch(r"(claim_[a-z_]+|jwks_[a-z_]+|signature|token_format|header|policy|key_import)",s):
                        stage=":"+s
                except Exception:
                    pass
            raise ValueError("worker_http_"+str(response.status)+stage)
        raw=response.read(100001)
        need(len(raw)<=100000,"response_size")
        return response.status,json.loads(raw) if raw else None
    finally:
        conn.close()

def readiness(mode):
    _,r=request("GET","/internal/v1/verify",mode)
    need(r["ok"] is True and r["wrapKeysReady"] is True and r["mode"]==mode
         and r["channel"]==CHANNEL and r["sourceSha"]==os.environ["GITHUB_SHA"],"worker_policy_mismatch")
    return r

def restore(data,directory):
    password=data["password"]
    signer=data["signerSha256"]
    need(re.fullmatch(r"[a-f0-9]{48}",password) and HASH.fullmatch(signer),"signing_format")
    raw=base64.b64decode(data["p12"],validate=True)
    need(0<len(raw)<=30000,"signing_size")
    path=directory/"signing.p12"
    path.write_bytes(raw)
    path.chmod(0o600)
    need(fingerprint(path,password)==signer,"signer_readback")
    return path,password,signer

def bootstrap(directory):
    readiness("bootstrap")
    status,data=request("GET","/internal/v1/"+CHANNEL+"/signing","bootstrap",expected=(200,404))
    if status==404:
        need(data=={"error":"signing_missing"},"signing_missing_unverified")
        password=secrets.token_hex(24)
        path=directory/"initial.p12"
        env=child_env()
        env["FBMN_KEY_PASSWORD"]=password
        run(["keytool","-genkeypair","-alias",ALIAS,"-keyalg","RSA","-keysize","3072",
             "-sigalg","SHA256withRSA","-validity","10000","-dname","CN="+LABEL+", O=Futurebook Mien Nam, C=VN",
             "-keystore",path,"-storetype","PKCS12","-storepass:env","FBMN_KEY_PASSWORD"],env)
        path.chmod(0o600)
        signer=fingerprint(path,password)
        _,r=request("PUT","/internal/v1/"+CHANNEL+"/signing","bootstrap",body={
            "p12":base64.b64encode(path.read_bytes()).decode(),"password":password,"signerSha256":signer},expected=(201,))
        need(r["signerSha256"]==signer,"bootstrap_fingerprint")
        _,data=request("GET","/internal/v1/"+CHANNEL+"/signing","bootstrap")
        need(data["signerSha256"]==signer,"bootstrap_readback")
    _,_,signer=restore(data,directory)
    state=readiness("bootstrap")
    need(state["signingInitialized"] is True and state["backupInitialized"] is True,"signing_backup_missing")
    print("FBMN "+CHANNEL+" durable signer SHA-256: "+signer,flush=True)


def verify_commissioned_instance(instance, platform, trusted, contract):
    """First NPP APK distribution, not a general production activation.

    The historical independently protected commissioning target is allowed
    only with the precise seven then-unknown public fields. Each completed
    value is pinned to the already commissioned instance/role contract.
    All other fields and protected inventory must agree. Live runtime checks
    and the provider-side exact-main publish authorization are still required.
    """
    validate_instance(instance, complete=True)
    old = validate_instance(trusted["target"])
    t = contract["targets"]["admin"]
    proof = contract["adminCommissioning"]
    pins = {
        "backend": {"apiOrigin": proof["apiOrigin"]},
        "cloudflare": {
            "imageWorker": urllib.parse.urlsplit(proof["imageOrigin"]).hostname.split(".")[0],
            "imageOrigin": proof["imageOrigin"],
            "releaseWorker": t["worker"], "releaseOrigin": t["origin"],
        },
        "admin": {"signerSha256": contract["signerFingerprints"]["admin"]},
        "connector": {"origin": platform["control"]["origin"]},
    }
    need(instance["repository"] == {**contract["repository"], "issue": 2}
         and instance["instanceId"] == t["instanceId"]
         and instance["cloudflare"]["accountId"] == contract["accountId"]
         and instance["cloudflare"]["releaseBucket"] == t["bucket"]
         and instance["admin"]["applicationId"] == t["applicationId"],
         "commissioned_target_mismatch")
    for group, fields in pins.items():
        need(all(instance[group][key] == value and value is not None
                 for key, value in fields.items()), "commissioned_target_mismatch")
    commissioning = json.loads(json.dumps(instance))
    for group, fields in pins.items():
        for key in fields:
            commissioning[group][key] = None
    # Never accept partial/mixed unknown fields, different resources, or
    # invented inventory. This compatibility is limited to the old exact
    # commissioning shape, not an arbitrary protected policy fallback.
    need(old == instance or (not instance["productionEnabled"]
         and not instance["connector"]["enabled"] and old == commissioning),
         "protected_target_mismatch")
    observed = trusted["inventory"]
    need(observed == inventory(old) or observed == inventory(instance),
         "protected_inventory_mismatch")


def authorize(env,event,get=api):
    sha=env.get("GITHUB_SHA","")
    actor=env.get("GITHUB_ACTOR","")
    need(SHA.fullmatch(sha) and env.get("GITHUB_REPOSITORY")==REPO and
         env.get("GITHUB_REPOSITORY_ID")=="1487165614" and env.get("GITHUB_REPOSITORY_OWNER_ID")=="301684921" and
         env.get("GITHUB_ACTOR_ID")=="301684921" and env.get("GITHUB_REF")=="refs/heads/main" and
         not env.get("GITHUB_HEAD_REF") and env.get("GITHUB_RUN_ATTEMPT")=="1" and
         env.get("GITHUB_EVENT_NAME")=="issue_comment","untrusted_context")
    issue,comment,repo=(event.get(k) or {} for k in ("issue","comment","repository"))
    need(event.get("action")=="created" and repo.get("id")==1487165614 and repo.get("full_name")==REPO and
         repo.get("default_branch")=="main" and issue.get("number")==2 and issue.get("state")=="open" and
         "pull_request" not in issue and all(u.get("id")==301684921 and u.get("type")=="User" and u.get("login")==actor
         for u in (event.get("sender") or {},comment.get("user") or {})),"untrusted_context")
    channel=next((c for c in TARGETS if comment.get("body")=="/apk bootstrap "+c+" "+sha),None)
    need(channel,"invalid_command")
    instance=validate_instance(load_json(ROOT/"config/instance.json"))
    trusted=verify_environment("repos/"+REPO,"fbmn-instance-production",get)
    need(instance["instanceId"]=="fbmn-order" and instance["productionEnabled"] is False and
         instance["repository"]=={"fullName":REPO,"id":1487165614,"ownerId":301684921,"ownerType":"User","releaseActorId":301684921,"issue":2}
         and instance["admin"]["applicationId"]=="vn.fbmn.sales","protected_target_mismatch")
    if channel=="customer-app":
        platform=validate_platform(load_json(ROOT/"config/platform.json"))
        contract=load_json(ROOT/"infra/apk-release/signing-contract.json")
        customer=platform["customer"]
        need(customer["releaseRepository"]==contract["repository"] and
             customer["applicationId"]==contract["targets"]["customer-app"]["applicationId"] and
             customer["signerSha256"] is None and customer["playReleaseEnabled"] is False,
             "customer_app_signer_already_pinned")
        verify_commissioned_instance(instance,platform,trusted,contract)
    else:
        need(trusted["target"]==instance,"protected_target_mismatch")
    verify_reviewed_main(instance["repository"],env,instance["admin"]["applicationId"],get)
    return channel

def main():
    global CHANNEL,ORIGIN,ALIAS,LABEL
    need(sys.argv[1:]==["production"],"invalid_command")
    event=json.loads(pathlib.Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    CHANNEL=authorize(os.environ,event)
    ORIGIN,ALIAS,LABEL=TARGETS[CHANNEL]
    with tempfile.TemporaryDirectory(prefix="fbmn-signer-bootstrap-") as temp:
        bootstrap(pathlib.Path(temp))
if __name__=="__main__":
    try:main()
    except Exception as e:
        code=str(e) if type(e) is ValueError and re.fullmatch(r"[a-z][a-z0-9_]{0,80}(?::(?:claim_[a-z_]+|jwks_[a-z_]+|signature|token_format|header|policy|key_import))?",str(e)) else "provider_or_signing_failed"
        raise SystemExit("FBMN signer bootstrap refused: "+code) from None
