#!/usr/bin/env python3
"""Build real FBMN clients without production keys; sign exact run artifacts in a separate job.
prepare is a private install/Play handoff, not a public release or NPP activation.
"""
import datetime, hashlib, http.client, json, os, pathlib, re, shutil, subprocess, sys, tempfile, urllib.parse, urllib.request, urllib.error, zipfile
import signer_bootstrap as sb
from signer_bootstrap import need,child_env,run,json_get,OPENER
from configure_firebase import resources,write_config
from verify_play_bundle import verify_bundle
from release_policy import api,verify_environment,verify_reviewed_main,preflight,verify_observed_targets,customer_inventory,inventory
from manifest import load_json,validate_instance,validate_platform
from firebase_inventory import read_config,InventoryError
ROOT=sb.ROOT
MOBILE=ROOT/"apps/mobile"
REPO=sb.REPO
TARGETS=sb.TARGETS
CONTRACT=load_json(ROOT/"infra/apk-release/signing-contract.json")
HASH=sb.HASH
SHA=sb.SHA
MAX_APK=100*1024*1024
MAX_ZIP=MAX_APK+2*1024*1024
BUILD_TOOLS="36.0.0"
RELEASE_USER_AGENT="FBMN-release/1.0"
CHANNEL=MODE=ORIGIN=PACKAGE=ALIAS=EXPECTED_SIGNER=""
PLAN=None

# Report only fixed phase names and numeric HTTP statuses; never log API
# response bodies, command arguments, environment contents or credentials.
def release_api(path):
    if "/environments/" in path:
        phase=("environment_policy_variable" if path.endswith("/variables/FBMN_RELEASE_POLICY")
               else "environment_branch_rules" if "/deployment-branch-policies?" in path
               else "environment_metadata")
    elif "/actions/" in path:
        phase="reviewed_ci"
    elif "/collaborators/" in path:
        phase="owner_permission"
    else:
        phase="github_release_identity"
    try:
        return api(path)
    except subprocess.CalledProcessError as error:
        status=re.search(r"\(HTTP ([1-5][0-9]{2})\)",error.stderr or "")
        raise ValueError(phase+"_http_"+status[1] if status else phase+"_request_failed") from None
    except (subprocess.TimeoutExpired,OSError):
        raise ValueError(phase+"_unavailable") from None
    except json.JSONDecodeError:
        raise ValueError(phase+"_invalid_json") from None


POLICY_ERRORS={
    "main-only protected environment":"environment_not_main_only",
    "exact main deployment branch policy":"environment_branch_rules_mismatch",
    "environment-scoped release policy":"environment_policy_variable_mismatch",
    "environment policy read credential missing":"environment_policy_read_token_missing",
    "protected policy size":"environment_policy_size_invalid",
    "duplicate protected policy key":"environment_policy_duplicate_key",
    "protected release policy":"environment_policy_schema_invalid",
    "protected environment identity":"environment_policy_id_mismatch",
    "provider inventory shape":"protected_inventory_shape_mismatch",
    "provider binding mismatch: play":"protected_inventory_play_mismatch",
    "provider binding mismatch: customerFirebase":"protected_inventory_firebase_mismatch",
    "provider binding mismatch: routing":"protected_inventory_routing_mismatch",
}

def diagnostic_code(error, phase="provider_or_build"):
    if isinstance(error,InventoryError):
        return "firebase_"+error.code+("_http_"+str(error.status) if error.status else "")
    if type(error) is ValueError:
        message=str(error)
        prefix="Invalid or untrusted instance field: "
        if message.startswith(prefix):
            return POLICY_ERRORS.get(message[len(prefix):],phase+"_invalid")
        if re.fullmatch(r"[a-z][a-z0-9_]{0,80}(?::(?:claim_[a-z_]+|jwks_[a-z_]+|signature|token_format|header|policy|key_import))?",message):
            return message
    return phase+"_failed"

def checked(phase,fn,*args,**kwargs):
    print("FBMN check: "+phase,flush=True)
    try:
        result=fn(*args,**kwargs)
    except Exception as error:
        raise ValueError(diagnostic_code(error,phase)) from None
    print("FBMN verified: "+phase,flush=True)
    return result

def https_origin(value):
    need(isinstance(value,str) and re.fullmatch(r"https://[a-z0-9-]+(?:\.[a-z0-9-]+)+",value)
         and not re.search(r"tando|tan-do|\.invalid$|\.test$|\.local$",value,re.I),"origin_invalid")
    return value

def verify_admin_distribution_target(instance, platform, trusted):
    sb.verify_commissioned_instance(instance, platform, trusted, CONTRACT)


def verify_customer_distribution_target(platform, trusted):
    # Only the known public signing certificates may have been absent from
    # the original protected policy. Never relax any routing/Firebase identity.
    old=validate_platform(trusted["target"])
    current=platform["customer"]
    need(current["signerSha256"]==CONTRACT["signerFingerprints"]["customer-app"] and
         current["uploadSignerSha256"]==CONTRACT["signerFingerprints"]["customer-upload"] and
         current["signerSha256"]!=current["uploadSignerSha256"],"customer_signer_mismatch")
    prior=json.loads(json.dumps(platform))
    prior["customer"]["signerSha256"]=None
    before_upload=json.loads(json.dumps(prior))
    before_upload["customer"]["uploadSignerSha256"]=None
    need(old==platform or (not current["playReleaseEnabled"] and old in (prior,before_upload)),
         "protected_platform_mismatch")
    verify_observed_targets(customer_inventory(old),trusted["inventory"])


def plan_for(env,event,get=release_api,*,inspect_only=False):
    sha,actor=env.get("GITHUB_SHA",""),env.get("GITHUB_ACTOR","")
    need(SHA.fullmatch(sha) and env.get("GITHUB_REPOSITORY")==REPO and
         env.get("GITHUB_REPOSITORY_ID")=="1487165614" and env.get("GITHUB_REPOSITORY_OWNER_ID")=="301684921" and
         env.get("GITHUB_ACTOR_ID")=="301684921" and env.get("GITHUB_REF")=="refs/heads/main" and
         not env.get("GITHUB_HEAD_REF") and env.get("GITHUB_RUN_ATTEMPT")=="1" and env.get("GITHUB_EVENT_NAME")=="issue_comment","untrusted_context")
    issue,comment,repo=(event.get(k) or {} for k in ("issue","comment","repository"))
    need(event.get("action")=="created" and repo.get("id")==1487165614 and repo.get("full_name")==REPO and
         repo.get("default_branch")=="main" and issue.get("number")==2 and issue.get("state")=="open" and
         "pull_request" not in issue and all(u.get("id")==301684921 and u.get("type")=="User" and u.get("login")==actor
         for u in (event.get("sender") or {},comment.get("user") or {})),"untrusted_context")
    commands=(("publish","admin"),("prepare","admin"),("prepare","customer-upload"),("publish","customer-app"),("prepare","customer-app"))
    if inspect_only:
        found=("publish","customer-app") if comment.get("body")=="/apk check customer-app "+sha else None
    else:
        found=next(((mode,ch) for mode,ch in commands
                    if comment.get("body")=="/apk "+mode+" "+ch+" "+sha),None)
    need(found,"invalid_command")
    mode,ch=found;t=CONTRACT["targets"][ch];signer=CONTRACT["signerFingerprints"][ch]
    instance=validate_instance(load_json(ROOT/"config/instance.json"))
    platform=validate_platform(load_json(ROOT/"config/platform.json"))
    if ch=="admin":
        need(instance["repository"]=={**CONTRACT["repository"],"issue":2} and instance["instanceId"]==t["instanceId"] and
             instance["admin"]["applicationId"]==t["applicationId"],"instance_mismatch")
        trusted=checked("admin_environment",verify_environment,"repos/"+REPO,"fbmn-instance-production",get)
        if mode=="publish":
            verify_admin_distribution_target(instance,platform,trusted)
        else:
            need(trusted["target"]==instance,"protected_target_mismatch")
        proof=CONTRACT["adminCommissioning"]
        api_origin=https_origin(instance["backend"]["apiOrigin"] or proof["apiOrigin"])
        image_origin=https_origin(instance["cloudflare"]["imageOrigin"] or proof["imageOrigin"])
        need(api_origin==proof["apiOrigin"] and image_origin==proof["imageOrigin"] and
             instance["cloudflare"]["accountId"]==CONTRACT["accountId"] and instance["cloudflare"]["releaseBucket"]==t["bucket"] and
             instance["admin"]["signerSha256"] in (None,signer),"commissioned_target_mismatch")
        if mode=="publish":
            # A Sales binary update is separately authorized by the exact owner
            # command, reviewed main, live unpaused business API and Worker
            # publish mode bound to this SHA. Never turn on other release gates.
            if instance["productionEnabled"]:
                preflight("admin",instance,platform,env,event,get)
            need(instance["backend"]["apiOrigin"]==api_origin and instance["cloudflare"]["imageOrigin"]==image_origin and
                 instance["cloudflare"]["releaseOrigin"]==t["origin"] and instance["cloudflare"]["releaseWorker"]==t["worker"] and
                 instance["admin"]["signerSha256"]==signer,"production_not_active")
        project,app=instance["admin"]["firebaseProjectId"],instance["admin"]["firebaseAppId"]
        settings={"FBMN_ADMIN_APPLICATION_ID":t["applicationId"],"FBMN_ADMIN_RELEASE_ORIGIN":t["origin"],
                  "FBMN_API_ORIGIN":api_origin,"FBMN_IMAGE_ORIGIN":image_origin}
        firebase_env="fbmn-instance-production"
    else:
        customer=platform["customer"];firebase_env="fbmn-customer-play-production"
        need(customer["releaseRepository"]==CONTRACT["repository"] and customer["applicationId"]==t["applicationId"] and
             customer["uploadSignerSha256" if ch=="customer-upload" else "signerSha256"]==signer and customer["distribution"]=="google-play","customer_platform_not_ready")
        trusted=checked("customer_environment",verify_environment,"repos/"+REPO,firebase_env,get)
        checked("customer_protected_target",verify_customer_distribution_target,platform,trusted)
        resolver=https_origin(customer["resolverOrigin"]);relay=https_origin(customer["relayOrigin"])
        need(resolver!=relay and resolver!=platform["control"]["origin"] and relay!=platform["control"]["origin"],"routing_isolation")
        settings={"FBMN_RESOLVER_ORIGIN":resolver,"FBMN_LINK_ORIGIN":resolver,"FBMN_LINK_HOST":urllib.parse.urlsplit(resolver).hostname}
        project,app=customer["firebaseProjectId"],customer["firebaseAppId"]
    checked("reviewed_main",verify_reviewed_main,instance["repository"],env,t["applicationId"] if ch=="admin" else None,get)
    need(isinstance(project,str) and re.fullmatch(r"[a-z][a-z0-9-]{1,62}",project) and isinstance(app,str) and
         re.fullmatch(r"1:[0-9]{5,20}:android:[0-9a-f]{8,64}",app),"firebase_identity")
    return {"mode":mode,"channel":ch,"sourceSha":sha,"target":t,"signer":signer,"settings":settings,
            "firebaseProject":project,"firebaseApp":app,"firebaseEnvironment":firebase_env}

def read_plan(*,inspect_only=False):
    global CHANNEL,MODE,ORIGIN,PACKAGE,ALIAS,EXPECTED_SIGNER,PLAN
    event=load_json(pathlib.Path(os.environ["GITHUB_EVENT_PATH"]))
    PLAN=plan_for(os.environ,event,inspect_only=inspect_only)
    CHANNEL,MODE=PLAN["channel"],PLAN["mode"]
    ORIGIN,ALIAS,sb.LABEL=TARGETS[CHANNEL]
    PACKAGE=PLAN["target"]["applicationId"]
    EXPECTED_SIGNER=PLAN["signer"]
    sb.CHANNEL,sb.ORIGIN,sb.ALIAS=CHANNEL,ORIGIN,ALIAS
    need(ORIGIN==PLAN["target"]["origin"],"signer_origin")
    return PLAN

def public_json(origin,path,method="GET",body=None,headers=None):
    u=https_origin(origin)+path
    raw=None if body is None else json.dumps(body).encode()
    req=urllib.request.Request(u,data=raw,headers={"Accept":"application/json","User-Agent":RELEASE_USER_AGENT,**(headers or {}),**({"Content-Type":"application/json"} if raw else {})},method=method)
    try:
        with OPENER.open(req,timeout=15) as response:
            b=response.read(65537);need(len(b)<=65536,"public_response_size")
            return response.status,json.loads(b),dict(response.headers)
    except urllib.error.HTTPError as e:
        status=e.code;e.close();return status,None,{}

def verify_runtime(p):
    if p["channel"]=="admin":
        origin=p["settings"]["FBMN_API_ORIGIN"]
        status,body,_=public_json(origin,"/readyz")
        need(status==200 and body.get("status")=="ready","api_not_ready")
        if p["mode"]=="prepare":
            # A real production-target build can be privately installed while
            # NPP commissioning remains locked. Never label this a live release.
            return
        status,_,_=public_json(origin,"/api/v1/me",headers={"X-Tando-Client":"android"})
        need(status==401,"npp_not_active")
        status,_,headers=public_json(origin,"/healthz")
        revision=next((v for k,v in headers.items() if k.lower()=="x-tando-revision"),None)
        need(status==200 and isinstance(revision,str) and SHA.fullmatch(revision),"live_revision_missing")
        # The provider revision must be on this repo's main history, not an
        # arbitrary build. Actual business acceptance is still required by
        # the independently enabled manifest policy.
        current=p["sourceSha"]
        if revision!=current:
            compare=api("repos/"+REPO+"/compare/"+revision+"..."+current)
            need(compare.get("status") in ("ahead","identical") and compare.get("merge_base_commit",{}).get("sha")==revision and
                 compare.get("total_commits",10000)<=250 and isinstance(compare.get("files"),list) and len(compare["files"])<300 and
                 not any(str(f.get("filename","")).startswith("backend/") or str(f.get("previous_filename","")).startswith("backend/") for f in compare["files"]),
                 "live_backend_revision_mismatch")
        status,_,_=public_json(p["settings"]["FBMN_IMAGE_ORIGIN"],"/health")
        need(status==200,"image_not_ready_http_"+str(status))
    else:
        platform=load_json(ROOT/"config/platform.json")
        for key in ("resolverOrigin","relayOrigin"):
            role="resolver" if key=="resolverOrigin" else "relay"
            status,_,_=checked(role+"_health",public_json,platform["customer"][key],"/health")
            need(status==200,role+"_not_ready_http_"+str(status))

def recheck():
    plan=read_plan()
    verify_runtime(plan)

def verified_firebase(p,*,write):
    raw=checked("firebase_config_read",read_config,p["firebaseEnvironment"],os.environ.get("FBMN_POLICY_READ_TOKEN",""))
    channel="admin" if p["channel"]=="admin" else "customer"
    identity={"expected_project":p["firebaseProject"],"expected_package":p["target"]["applicationId"],"expected_app_id":p["firebaseApp"]}
    if write:
        checked("firebase_identity",write_config,raw,channel,root=MOBILE,**identity)
    else:
        checked("firebase_identity",resources,raw,channel,**identity)

def inspect_customer():
    p=read_plan(inspect_only=True)
    verify_runtime(p)
    verified_firebase(p,write=False)
    print("FBMN Customer release preflight passed (read-only; no build, signing or publication)",flush=True)

def configure():
    p=read_plan();verify_runtime(p)
    verified_firebase(p,write=True)
    with open(os.environ["GITHUB_ENV"],"a",encoding="utf8") as f:
        for k,v in {"FBMN_ANDROID_CHANNEL":CHANNEL,**p["settings"]}.items():
            need(isinstance(v,str) and "\n" not in v and "\r" not in v,"invalid_build_env")
            f.write(k+"="+v+"\n")
    print("Verified production client target "+CHANNEL+"; no signer available in build job",flush=True)

def digest(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def version():
    m = re.search(r"(?m)^version:\s*([0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9.-]+)?)\+([0-9]+)\s*$",
                  (MOBILE/"pubspec.yaml").read_text())
    need(m and len(m[1]) <= 64 and 0 < int(m[2]) <= 2100000000, "invalid_version")
    return m[1], int(m[2])

def tools():
    path = pathlib.Path(os.environ["ANDROID_HOME"])/"build-tools"/BUILD_TOOLS
    need(all((path/x).is_file() for x in ("aapt","apksigner","zipalign")), "pinned_build_tools_missing")
    return path


def verify_candidate(apk):
    need(apk.is_file() and 0<apk.stat().st_size<=MAX_APK,"candidate_size")
    name,code=version()
    if CHANNEL in ("customer-app","customer-upload"):
        need(code%2==0 and code<2100000000,"customer_version_parity")
    if CHANNEL=="customer-upload":
        verify_bundle(apk,name,code+1)
        return name,code+1
    info=run([tools()/"aapt","dump","badging",apk]).decode("utf8")
    match=re.search(r"(?m)^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'",info)
    minimum=re.search(r"(?m)^sdkVersion:'([0-9]+)'$",info)
    label="FBMN Sales" if CHANNEL=="admin" else "FBMN Order"
    need(match and match.groups()==(PACKAGE,str(code),name) and minimum and int(minimum[1])>=23 and
         "application-debuggable" not in info and ("application-label:'"+label+"'") in info,"candidate_identity")
    permissions=run([tools()/"aapt","dump","permissions",apk]).decode("utf8")
    # Match the actual flavor manifest and Android CI contract. Customer
    # uses a one-shot, user-requested foreground delivery location; only
    # Admin may install its own APK update. Neither may track in background.
    foreground=("android.permission.ACCESS_COARSE_LOCATION","android.permission.ACCESS_FINE_LOCATION")
    requested=set(re.findall(r"(?m)^\s*uses-permission(?:-sdk-[0-9]+)?:\s+name='([^']+)'",permissions))
    need(CHANNEL in ("admin","customer-app") and
         ("android.permission.REQUEST_INSTALL_PACKAGES" in requested)==(CHANNEL=="admin") and
         "android.permission.ACCESS_BACKGROUND_LOCATION" not in requested and
         all((permission in requested)==(CHANNEL=="customer-app") for permission in foreground),
         "candidate_permissions")
    if CHANNEL=="customer-app":
        target=re.search(r"(?m)^targetSdkVersion:'([0-9]+)'$",info)
        manifest=run([tools()/"aapt","dump","xmltree",apk,"AndroidManifest.xml"]).decode("utf8")
        need(target and int(target[1])>=36 and (PACKAGE+".updates") not in manifest,"customer_apk_contract")
    return name,code

def verified_signer(output):
    counts=re.findall(r"(?m)^Number of signers: ([0-9]+)[ \t]*\r?$",output)
    hashes=re.findall(r"(?m)^Signer #([0-9]+) certificate SHA-256 digest: ([0-9a-fA-F]{64})[ \t]*\r?$",output)
    need(counts==["1"] and len(hashes)==1 and hashes[0][0]=="1","apk_signer_invalid")
    return hashes[0][1].lower()


def github(path):
    return api("repos/"+REPO+path)

def artifact_identity(run,jobs,artifacts,sha,ch,run_id):
    need(run.get("id")==run_id and run.get("head_sha")==sha and run.get("event")=="issue_comment" and run.get("head_branch")=="main"
         and run.get("path")==".github/workflows/apk-release.yml" and run.get("run_attempt")==1 and
         run.get("repository",{}).get("id")==1487165614 and run.get("head_repository",{}).get("id")==1487165614,"candidate_run_mismatch")
    need(jobs.get("total_count")==len(jobs.get("jobs",[])) and artifacts.get("total_count")==len(artifacts.get("artifacts",[])),"artifact_inventory_incomplete")
    found=[j for j in jobs["jobs"] if j.get("name")=="build" and j.get("run_id")==run_id and j.get("head_sha")==sha and
           j.get("run_attempt")==1 and j.get("status")=="completed" and j.get("conclusion")=="success" and
           sum(s.get("name")=="Retain exact unsigned production candidate" and s.get("conclusion")=="success" for s in j.get("steps",[]))==1]
    need(len(found)==1,"artifact_producer_mismatch")
    name="fbmn-android-candidate-"+sha+"-1"
    matches=[a for a in artifacts["artifacts"] if a.get("name")==name]
    need(len(matches)==1,"artifact_missing")
    a=matches[0]
    need(type(a.get("id")) is int and a["id"]>0 and a.get("expired") is False and
         re.fullmatch(r"sha256:[a-f0-9]{64}",a.get("digest") or "") and 0<a.get("size_in_bytes",0)<=MAX_ZIP,"artifact_metadata")
    return a

def storage_url(value):
    u=urllib.parse.urlsplit(value or "")
    need(u.scheme=="https" and u.hostname and not u.username and not u.password and
         u.port is None and not u.fragment,"artifact_redirect_invalid")
    return value


def fetch_candidate(directory):
    rid=int(os.environ["GITHUB_RUN_ID"]);prefix="/actions/runs/"+str(rid);sha=os.environ["GITHUB_SHA"]
    a=artifact_identity(github(prefix),github(prefix+"/jobs?filter=latest&per_page=100"),
                         github(prefix+"/artifacts?per_page=100"),sha,CHANNEL,rid)
    url="https://api.github.com/repos/"+REPO+"/actions/artifacts/"+str(a["id"])+"/zip"
    try:
        with OPENER.open(urllib.request.Request(url,headers={"Authorization":"Bearer "+os.environ["GH_TOKEN"]}),timeout=30):
            raise ValueError("artifact_redirect_invalid")
    except urllib.error.HTTPError as ex:
        need(ex.code==302,"artifact_redirect_invalid")
        dest=storage_url(ex.headers.get("Location"));ex.close()
    archive=directory/"candidate.zip";count=0
    with OPENER.open(urllib.request.Request(dest),timeout=180) as response, archive.open("xb") as f:
        while chunk:=response.read(1024*1024):
            count+=len(chunk);need(count<=MAX_ZIP,"artifact_size");f.write(chunk)
    need("sha256:"+digest(archive)==a["digest"],"artifact_digest")
    filename="candidate.aab" if CHANNEL=="customer-upload" else "candidate.apk"
    candidate=directory/filename
    with zipfile.ZipFile(archive) as z:
        need(z.namelist()==[filename] and 0<z.getinfo(filename).file_size<=MAX_APK,"artifact_entries")
        with z.open(filename) as src,candidate.open("xb") as dst:shutil.copyfileobj(src,dst)
    verify_candidate(candidate)
    return candidate

def oidc(mode):
    u=urllib.parse.urlsplit(os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"])
    need(u.scheme=="https" and u.hostname and u.hostname.endswith(".actions.githubusercontent.com")
         and not u.username and not u.password and u.port is None and not u.fragment,"oidc_origin")
    query=urllib.parse.parse_qsl(u.query,keep_blank_values=True)
    query=[(k,v) for k,v in query if k!="audience"]
    query.append(("audience","fbmn-order-signer-v1:1487165614:"+CHANNEL+":"+mode))
    url=urllib.parse.urlunsplit((u.scheme,u.netloc,u.path,urllib.parse.urlencode(query),""))
    value=json_get(url,{"Authorization":"Bearer "+os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]},20000)["value"]
    need(isinstance(value,str) and len(value)<=11900 and re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",value),"oidc_token")
    return value


def request(method,path,mode=None,body=None,file=None,download=None,expected=(200,),headers=None):
    need(CHANNEL in TARGETS and ORIGIN==TARGETS[CHANNEL][0] and
         (path=="/internal/v1/verify" or path=="/internal/v1/"+CHANNEL+"/signing" or
          (CHANNEL in ("admin","customer-app") and re.fullmatch(r"/(?:internal/v1/"+CHANNEL+r"/releases/[1-9][0-9]*/(?:apk|promote|state|signing)|v1/apps/"+CHANNEL+r"/(?:latest|download/[1-9][0-9]*\.apk))",path)) or
          (CHANNEL=="customer-upload" and re.fullmatch(r"/internal/v1/customer-upload/bundles/[1-9][0-9]*/(?:aab|state)",path))),
         "invalid_path")
    h={"Accept":"application/json","Accept-Encoding":"identity","User-Agent":RELEASE_USER_AGENT}
    h.update(headers or {})
    if mode:
        h["Authorization"]="Bearer "+oidc(mode)
    if body is not None:
        body=json.dumps(body,separators=(",",":")).encode()
        h.update({"Content-Type":"application/json","Content-Length":str(len(body))})
    if file:
        h.update({"Content-Type":"application/vnd.android.package-archive","Content-Length":str(file.stat().st_size)})
    conn=http.client.HTTPSConnection(urllib.parse.urlsplit(ORIGIN).hostname,timeout=180)
    try:
        if file:
            with file.open("rb") as stream:
                conn.request(method,path,body=stream,headers=h)
        else:
            conn.request(method,path,body=body,headers=h)
        response=conn.getresponse()
        if response.status not in expected:
            # A bounded, allowlisted diagnostic helps debug OIDC without printing responses.
            stage=""
            if response.status==401:
                try:
                    raw=json.loads(response.read(4096))
                    s=raw.get("stage")
                    if isinstance(s,str) and re.fullmatch(r"(claim_[a-z_]+|jwks_[a-z_]+|signature|token_format|header|policy|key_import)",s):
                        stage=":"+s
                except Exception:
                    pass
            raise ValueError("worker_http_"+str(response.status)+stage)
        if download:
            count=0
            with download.open("xb") as dst:
                while chunk:=response.read(1024*1024):
                    count+=len(chunk)
                    need(count<=MAX_APK,"download_size")
                    dst.write(chunk)
            return response.status,count,dict(response.getheaders())
        raw=response.read(100001)
        need(len(raw)<=100000,"response_size")
        return response.status,json.loads(raw) if raw else None
    finally:
        conn.close()


def readiness(mode):
    _,r=request("GET","/internal/v1/verify",mode)
    need(r["ok"] is True and r["wrapKeysReady"] is True and r["mode"]==mode and r["channel"]==CHANNEL and
         r["sourceSha"]==os.environ["GITHUB_SHA"] and r["authorizedRunId"]==os.environ["GITHUB_RUN_ID"] and r["signerSha256"]==EXPECTED_SIGNER and
         r["signingInitialized"] is True and r["backupInitialized"] is True,"worker_policy_mismatch")
    return r

def restore(data,directory):
    key,password,signer=sb.restore(data,directory)
    need(signer==EXPECTED_SIGNER,"protected_signer_mismatch")
    return key,password,signer

def sign(candidate,key,password,signer,directory):
    aligned=directory/"aligned.apk"
    signed=directory/("fbmn-sales.apk" if CHANNEL=="admin" else "fbmn-order.apk")
    t=tools()
    run([t/"zipalign","-f","-P","16","4",candidate,aligned])
    env=child_env()
    env["FBMN_APKSIGN_PASSWORD"]=password
    run([t/"apksigner","sign","--ks",key,"--ks-type","PKCS12","--ks-key-alias",ALIAS,
         "--ks-pass","env:FBMN_APKSIGN_PASSWORD","--key-pass","env:FBMN_APKSIGN_PASSWORD",
         "--debuggable-apk-permitted","false","--out",signed,aligned],env)
    verify_candidate(signed)
    actual=verified_signer(run([t/"apksigner","verify","--verbose","--print-certs",signed]).decode())
    need(actual==signer,"apk_signer_mismatch")
    return signed

def verify_signed(apk, signer):
    verify_candidate(apk)
    actual=verified_signer(run([tools()/"apksigner","verify","--verbose","--print-certs",apk]).decode())
    need(actual==signer,"apk_signer_mismatch")


def manifest_fields(name,code,signer,size,sha):
    return {"schema":1,"app":CHANNEL,"channel":CHANNEL,"packageName":PACKAGE,
            "versionCode":code,"versionName":name,"minSupportedVersionCode":1,"size":size,"sha256":sha,
            "signerSha256":signer,"objectKey":CHANNEL+"/releases/"+str(code)+"/fbmn-"+CHANNEL+".apk",
            "notes":("FBMN Sales " if CHANNEL=="admin" else "FBMN Order ")+name}

def exact_manifest(value, stable):
    need(isinstance(value,dict) and set(value)==set(stable)|{"releasedAt"}
         and all(value[k]==v for k,v in stable.items())
         and isinstance(value["releasedAt"],str)
         and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z",value["releasedAt"]),
         "manifest_readback")
    return value

def verify_download(path,mode,headers,apk,directory,label):
    # Check the exact immutable bytes and range before exposing a new release,
    # and repeat through the public route after the latest pointer commits.
    size,sha=apk.stat().st_size,digest(apk)
    downloaded=directory/(label+".apk")
    _,count,_=request("GET",path,mode,headers=headers,download=downloaded)
    need(count==size and digest(downloaded)==sha,"download_digest")
    ranged=directory/(label+"-range.bin")
    end=min(1023,size-1)
    _,n,h=request("GET",path,mode,headers={**headers,"Range":"bytes=0-"+str(end)},download=ranged,expected=(206,))
    response_headers={k.lower():v for k,v in h.items()}
    with apk.open("rb") as stream:
        need(n==end+1 and ranged.read_bytes()==stream.read(end+1)
             and response_headers.get("content-range")=="bytes 0-"+str(end)+"/"+str(size),"download_range")
    return downloaded


def publish(directory,candidate):
    state=readiness("publish")
    name,code=verify_candidate(candidate)
    signer=state["signerSha256"]
    candidate_headers={"X-Candidate-SHA256":digest(candidate)}
    prefix="/internal/v1/"+CHANNEL+"/releases/"+str(code)
    _,observed=request("GET",prefix+"/state","publish",headers=candidate_headers)
    phase=observed.get("status")
    need(phase in ("missing","staged","recorded","published"),"invalid_release_state")
    if phase=="missing":
        # Access signing material only if there is no existing immutable APK.
        path=prefix+"/signing" if CHANNEL=="customer-app" else "/internal/v1/"+CHANNEL+"/signing"
        _,data=request("GET",path,"publish",headers=candidate_headers)
        key,password,restored=restore(data,directory)
        need(restored==signer,"protected_signer_mismatch")
        apk=sign(candidate,key,password,signer,directory)
        size,sha=apk.stat().st_size,digest(apk)
        recheck()
        readiness("publish")
        _,receipt=request("PUT",prefix+"/apk","publish",file=apk,
                          headers={**candidate_headers,"X-APK-SHA256":sha},expected=(200,201))
        need(receipt["size"]==size and receipt["sha256"]==sha,"stage_receipt")
    else:
        # Never re-sign an already staged or published version. Recover the
        # exact object bound to the candidate digest, then verify its APK.
        size,sha=observed["size"],observed["sha256"]
        need(type(size) is int and 0<size<=MAX_APK and HASH.fullmatch(sha or ""),"invalid_release_state")
        apk=directory/"recovered.apk"
        _,count,_=request("GET",prefix+"/apk","publish",headers=candidate_headers,download=apk)
        need(count==size and digest(apk)==sha,"staged_digest")
    verify_signed(apk,signer)
    stable=manifest_fields(name,code,signer,size,sha)
    if phase in ("recorded","published"):
        m=exact_manifest(observed["manifest"],stable)
    else:
        m={**stable,"releasedAt":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")}
    if phase!="published":
        # A failed pre-public check keeps latest unchanged. A failure after CAS
        # is an ambiguous publication result; fresh exact owner command recovers.
        staged=verify_download(prefix+"/apk","publish",candidate_headers,apk,directory,"staged")
        verify_signed(staged,signer)
        recheck()
        readiness("publish")
        _,promoted=request("POST",prefix+"/promote","publish",body=m,headers=candidate_headers)
        m=exact_manifest(promoted,stable)
        print("FBMN "+CHANNEL+" latest pointer committed; verifying public delivery",flush=True)
    else:
        print("FBMN "+CHANNEL+" existing publication found; read-only verification",flush=True)
    _,public=request("GET","/v1/apps/"+CHANNEL+"/latest")
    need(public=={**m,"downloadUrl":"/v1/apps/"+CHANNEL+"/download/"+str(code)+".apk"},"public_manifest")
    downloaded=verify_download(public["downloadUrl"],None,{},apk,directory,"public")
    verify_signed(downloaded,signer)
    print(("FBMN Sales APK live " if CHANNEL=="admin" else "FBMN Customer APK live ")+json.dumps({"sourceSha":os.environ["GITHUB_SHA"],"versionCode":code,
          "versionName":name,"packageName":PACKAGE,"sha256":sha,"signerSha256":signer,
          "size":size,"installUrl":ORIGIN+"/v1/apps/"+CHANNEL+"/install.apk"}),flush=True)


def prepare(directory,candidate):
    readiness("prepare");name,code=verify_candidate(candidate)
    output=directory/("fbmn-sales.apk" if CHANNEL=="admin" else "fbmn-order.apk" if CHANNEL=="customer-app" else "fbmn-order.aab")
    candidate_hash=digest(candidate);headers={"X-Candidate-SHA256":candidate_hash}
    prefix="/internal/v1/customer-upload/bundles/"+str(code)
    phase="missing"
    if CHANNEL=="customer-upload":
        _,observed=request("GET",prefix+"/state","prepare",headers=headers)
        phase=observed.get("status");need(phase in ("missing","staged"),"bundle_state")
    if phase=="missing":
        # Customer app handoff uses only the candidate-bound signing endpoint.
        # No Customer APK or manifest is written to R2 in prepare mode.
        if CHANNEL=="customer-app":
            _,data=request("GET","/internal/v1/customer-app/releases/"+str(code)+"/signing","prepare",headers=headers)
        else:
            _,data=request("GET","/internal/v1/"+CHANNEL+"/signing","prepare")
        key,password,signer=restore(data,directory)
        if CHANNEL in ("admin","customer-app"):
            output=sign(candidate,key,password,signer,directory)
        else:
            with zipfile.ZipFile(candidate) as z:
                need(not any(re.fullmatch(r"(?i)META-INF/[^/]+\.(SF|RSA|DSA|EC)",n) for n in z.namelist()),"candidate_already_signed")
            env=child_env();env["FBMN_KEY_PASSWORD"]=password
            run(["jarsigner","-keystore",key,"-storetype","PKCS12","-storepass:env","FBMN_KEY_PASSWORD",
                 "-keypass:env","FBMN_KEY_PASSWORD","-sigalg","SHA256withRSA","-digestalg","SHA-256",
                 "-signedjar",output,candidate,ALIAS],env)
            verify_candidate(output)
            run(["java",MOBILE/"scripts/VerifyBundleSigner.java",output,EXPECTED_SIGNER])
            recheck();readiness("prepare")
            size,sha=output.stat().st_size,digest(output)
            _,receipt=request("PUT",prefix+"/aab","prepare",file=output,
                              headers={**headers,"X-APK-SHA256":sha},expected=(200,201))
            need(receipt=={"size":size,"sha256":sha},"bundle_stage_receipt")
    else:
        size,sha=observed["size"],observed["sha256"]
        _,count,_=request("GET",prefix+"/aab","prepare",download=output,headers=headers)
        need(count==size and digest(output)==sha,"bundle_digest")
    if CHANNEL=="customer-upload":
        verify_candidate(output);run(["java",MOBILE/"scripts/VerifyBundleSigner.java",output,EXPECTED_SIGNER])
        recovered=directory/"readback.aab"
        _,count,_=request("GET",prefix+"/aab","prepare",download=recovered,headers=headers)
        need(count==output.stat().st_size and digest(recovered)==digest(output),"bundle_readback")
        run(["java",MOBILE/"scripts/VerifyBundleSigner.java",recovered,EXPECTED_SIGNER])
    else:verify_signed(output,EXPECTED_SIGNER)
    if CHANNEL=="customer-app":
        recheck();readiness("prepare")
    # Only the final binary and public receipt leave this temporary directory.
    dest=pathlib.Path(os.environ["RUNNER_TEMP"])/"fbmn-signed-output";dest.mkdir(exist_ok=False)
    shutil.copyfile(output,dest/output.name)
    (dest/"receipt.json").write_text(json.dumps({"sourceSha":os.environ["GITHUB_SHA"],"channel":CHANNEL,"packageName":PACKAGE,
        "versionName":name,"versionCode":code,"signerSha256":EXPECTED_SIGNER,"candidateSha256":candidate_hash,
        "sha256":digest(output),"size":output.stat().st_size,"published":False},indent=2)+"\n")
    print("FBMN signed "+CHANNEL+" private artifact verified; not published",flush=True)

def main():
    need(sys.argv[1:] in (["configure"],["sign"],["check"]),"invalid_command")
    if sys.argv[1]=="check":inspect_customer();return
    if sys.argv[1]=="configure":configure();return
    recheck()
    with tempfile.TemporaryDirectory(prefix="fbmn-android-release-") as tmp:
        directory=pathlib.Path(tmp);candidate=fetch_candidate(directory)
        if MODE=="publish":
            need(CHANNEL in ("admin","customer-app"),"invalid_command")
            publish(directory,candidate)
        else:
            need(MODE=="prepare","invalid_command")
            prepare(directory,candidate)

if __name__=="__main__":
    try:main()
    except Exception as error:
        code=diagnostic_code(error)
        raise SystemExit("FBMN Android release refused: "+code) from None
