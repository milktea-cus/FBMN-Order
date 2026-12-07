#!/usr/bin/env python3
"""Production-only release runner. No secrets in artifacts, CLI arguments or logs."""
import base64
import datetime
import hashlib
import http.client
import json
import os
import pathlib
import re
import secrets
import subprocess
import tempfile
import sys
import shutil
import urllib.parse
import urllib.request

from check_release_approval import require_current_actor, issue_channel

ROOT = pathlib.Path(__file__).resolve().parents[1]
PACKAGES = {"admin": "vn.tando.sales", "customer": "vn.tando.order"}
AUDIENCE = "tando-apk-release-v1"
ADMIN_ISSUE_AUDIENCE = "tando-apk-admin-release-v1"
MAX_APK = 100 * 1024 * 1024
BUILD_TOOLS_VERSION = "36.0.0"

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def token():
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"]
    audience = AUDIENCE
    if os.environ.get("GITHUB_EVENT_NAME") == "issue_comment" and issue_channel() == "admin":
        audience = ADMIN_ISSUE_AUDIENCE
    url += ("&" if "?" in url else "?") + urllib.parse.urlencode({"audience": audience})
    request = urllib.request.Request(url, headers={
        "Authorization": "Bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)["value"]

def origin():
    parsed = urllib.parse.urlsplit(os.environ["TANDO_APK_RELEASE_URL"])
    require(parsed.scheme == "https" and parsed.hostname and not parsed.username
            and not parsed.password and parsed.port in (None,443)
            and parsed.path in ("","/") and not parsed.query and not parsed.fragment,
            "invalid production Worker URL")
    require(re.fullmatch(r"tando-apk-release\.[a-z0-9-]+\.workers\.dev", parsed.hostname),
            "unexpected Worker host")
    return parsed.hostname

def require_current_main():
    """Fail closed if main advanced since this exact SHA passed the CI gate."""
    expected = os.environ.get("GITHUB_SHA", "")
    require(re.fullmatch(r"[a-f0-9]{40}", expected) is not None, "invalid release commit SHA")
    require(bool(os.environ.get("GH_TOKEN")), "missing read-only GitHub token")
    result = subprocess.run(
        ["gh", "api", "--method", "GET",
         "repos/doduytan750-arch/tando/git/ref/heads/main", "--jq", ".object.sha"],
        check=True, capture_output=True, text=True, timeout=30)
    require(result.stdout.strip() == expected, "main advanced; dispatch a fresh release after CI passes")

def require_current_release_access():
    """Recheck authorization and main immediately before a sensitive request."""
    require_current_actor()
    require_current_main()

def request(method, path, payload=None, upload=None, download=None, sha=None,
            public=False, expected=(200,)):
    headers = {"Accept": "application/json", "User-Agent":"tando-apk-release/1"}
    if not public:
        headers["Authorization"] = "Bearer " + token()
    conn = http.client.HTTPSConnection(origin(), timeout=180)
    try:
        if upload:
            headers.update({"Content-Length":str(upload.stat().st_size),
                            "Content-Type":"application/vnd.android.package-archive",
                            "X-Apk-Sha256":sha})
            with upload.open("rb") as f:
                require_current_release_access()
                conn.request(method,path,body=f,headers=headers)
        else:
            body = json.dumps(payload,separators=(",",":")).encode() if payload is not None else None
            if body is not None:
                headers["Content-Type"] = "application/json"
                headers["Content-Length"] = str(len(body))
            if method in ("PUT", "POST", "PATCH", "DELETE") or (
                    not public and (path == "/internal/v1/verify" or
                                    re.fullmatch(r"/internal/v1/(admin|customer)/signing", path))):
                require_current_release_access()
            conn.request(method,path,body=body,headers=headers)
        response = conn.getresponse()
        if path == "/internal/v1/verify" and response.status == 401:
            # Parse a small fixed error label, never print arbitrary response content.
            raw = response.read(2049)
            stage = "unknown"
            allowed = {"token_format","header","jwks_fetch","jwks_parse","jwks_key","key_import","signature","unauthorized",
                       "jwks_snapshot_missing","jwks_snapshot_invalid","jwks_snapshot_expired",
                       *("claim_"+k for k in ("claims_shape","iss","aud","sub","repository","repository_id",
                           "repository_owner_id","actor_id","run_attempt","runner_environment","ref_type","workflow_sha",
                           "ref","event_name","workflow_ref","job_workflow_ref","environment","sha","run_id",
                           "time_type","expired","not_before","issued_at","lifetime"))}
            try:
                value = json.loads(raw).get("stage")
                if isinstance(value,str) and value in allowed:
                    stage = value
            except (ValueError, AttributeError):
                pass
            raise RuntimeError("OIDC rejected by Worker: " + stage)
        require(response.status in expected, f"Worker rejected {method} {path} (HTTP {response.status})")
        if download:
            size = 0
            with download.open("wb") as f:
                while chunk := response.read(1024*1024):
                    size += len(chunk)
                    require(size <= MAX_APK, "readback too large")
                    f.write(chunk)
            return size
        raw = response.read(65537)
        require(len(raw) <= 65536, "oversized response")
        return json.loads(raw) if raw else None
    finally:
        conn.close()

def fingerprint(path, password):
    env = dict(os.environ, TANDO_KEY_PASSWORD=password)
    der = subprocess.check_output(["keytool","-exportcert","-alias","tando",
        "-keystore",str(path),"-storetype","PKCS12","-storepass:env","TANDO_KEY_PASSWORD"],
        env=env,stderr=subprocess.DEVNULL)
    return hashlib.sha256(der).hexdigest()

def restore(ch, directory):
    data = request("GET",f"/internal/v1/{ch}/signing")
    password = data["password"]
    require(re.fullmatch(r"[a-f0-9]{48}",password), "invalid signing password format")
    path = directory / "signing.p12"
    path.write_bytes(base64.b64decode(data["p12"],validate=True))
    path.chmod(0o600)
    signer = fingerprint(path,password)
    require(signer == data["signerSha256"], "restored certificate mismatch")
    return path,password,signer

def bootstrap(ch, directory):
    password = secrets.token_hex(24)
    env = dict(os.environ,TANDO_KEY_PASSWORD=password)
    path = directory / "new.p12"
    subprocess.run(["keytool","-genkeypair","-alias","tando","-keyalg","RSA",
        "-keysize","3072","-sigalg","SHA256withRSA","-validity","10000",
        "-dname",f"CN=Tan Do {ch}, O=Tan Do, C=VN","-keystore",str(path),
        "-storetype","PKCS12","-storepass:env","TANDO_KEY_PASSWORD"],
        env=env,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    path.chmod(0o600)
    cert = fingerprint(path,password)
    result = request("PUT",f"/internal/v1/{ch}/signing",payload={
        "p12":base64.b64encode(path.read_bytes()).decode(),
        "password":password,"signerSha256":cert},expected=(201,))
    require(result["signerSha256"] == cert,"bootstrap fingerprint mismatch")
    _,_,restored = restore(ch,directory)
    require(restored == cert,"key readback mismatch")
    print(f"{ch} durable signer SHA-256: {cert}")

def version():
    match = re.search(r"(?m)^version:\s*([0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9.-]+)?)\+([0-9]+)\s*$",
                      (ROOT/"pubspec.yaml").read_text())
    require(match is not None,"invalid pubspec version")
    name,code=match.group(1),int(match.group(2))
    require(0<code<=2100000000 and len(name)<=64,"invalid Android version")
    return name,code

def build_tools():
    # Never silently select a newer CLI with incompatible output semantics.
    tools = pathlib.Path(os.environ["ANDROID_HOME"]) / "build-tools" / BUILD_TOOLS_VERSION
    require(all((tools / binary).is_file() for binary in ("apksigner", "aapt", "zipalign")),
            "pinned Android build tools missing: " + BUILD_TOOLS_VERSION)
    return tools

def verified_signer(certs):
    """Parse only the pinned, independently cryptographically verified CLI output.

    Unrecognized output is a tool/format failure, not a mismatched certificate.
    Never use a public-key digest or stamp certificate as the APK signer.
    """
    counts = re.findall(r"(?m)^Number of signers: ([0-9]+)[ \t]*\r?$", certs)
    require(counts == ["1"], "APK must have exactly one verified signer")
    hashes = re.findall(r"(?m)^Signer #([0-9]+) certificate SHA-256 digest: ([0-9a-fA-F]{64})[ \t]*\r?$", certs)
    require(len(hashes) == 1 and hashes[0][0] == "1", "APK signer certificate output unrecognized")
    return hashes[0][1].lower()

def verify_apk(apk,ch,name,code,signer):
    tools=build_tools()
    info=subprocess.check_output([str(tools/"aapt"),"dump","badging",str(apk)],text=True)
    package=re.search(r"(?m)^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'",info)
    require(package and package.groups()==(PACKAGES[ch],str(code),name),"APK package/version mismatch")
    minimum_sdk=re.search(r"(?m)^sdkVersion:'([0-9]+)'$",info)
    require(minimum_sdk and int(minimum_sdk.group(1))>=23,"APK minimum SDK must support secure sessions")
    require("application-debuggable" not in info, "release APK must not be debuggable")
    certs=subprocess.check_output([str(tools/"apksigner"),"verify","--verbose","--print-certs",str(apk)],text=True)
    actual = verified_signer(certs)
    print(f"APK signer verification: build-tools={BUILD_TOOLS_VERSION}, expected={signer}, actual={actual}", flush=True)
    require(actual == signer,"APK signer mismatch")

def sign_with_durable_key(apk, key, password, directory):
    """Final-sign a mismatched Flutter APK with the existing R2-provisioned identity.

    apksigner replaces existing signatures; no new keystore is generated.
    Keep both the password and GitHub OIDC credentials out of process arguments.
    """
    signed = directory / "durable-signed.apk"
    tools = build_tools()
    env = {k: v for k, v in os.environ.items() if k not in (
        "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
        "GH_TOKEN", "GITHUB_TOKEN", "TANDO_SIGNING_PASSWORD", "TANDO_KEY_PASSWORD")}
    env["TANDO_APKSIGN_PASSWORD"] = password
    subprocess.run([str(tools / "apksigner"), "sign",
        "--ks", str(key), "--ks-type", "PKCS12", "--ks-key-alias", "tando",
        "--ks-pass", "env:TANDO_APKSIGN_PASSWORD",
        "--key-pass", "env:TANDO_APKSIGN_PASSWORD",
        "--debuggable-apk-permitted", "false",
        "--out", str(signed), str(apk)],
        env=env, check=True, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, timeout=180)
    require(signed.is_file() and 0 < signed.stat().st_size <= MAX_APK,
            "final-signed APK missing or oversized")
    return signed

def api_origin():
    value=os.environ.get("TANDO_API_ORIGIN","")
    require(re.fullmatch(r"https://[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::443)?/?",value) is not None,
            "TANDO_API_ORIGIN must be a configured HTTPS production origin")
    parsed=urllib.parse.urlsplit(value)
    host=parsed.hostname or ""
    labels=host.split(".")
    require(len(host)<=253 and len(labels)>=2
            and all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?",label,re.IGNORECASE) for label in labels)
            and re.match(r"[a-z]",labels[-1],re.IGNORECASE) is not None,
            "TANDO_API_ORIGIN must be a valid DNS host, not an IP literal")
    return "https://"+host

def build_env(key,password):
    env=dict(os.environ,TANDO_SIGNING_STORE=str(key),TANDO_SIGNING_PASSWORD=password)
    # Strip release credentials from the build subprocess.
    env.pop("ACTIONS_ID_TOKEN_REQUEST_TOKEN",None)
    env.pop("ACTIONS_ID_TOKEN_REQUEST_URL",None)
    env.pop("GH_TOKEN",None)
    env.pop("GITHUB_TOKEN",None)
    env.pop("TANDO_FIREBASE_ANDROID_CONFIG",None)
    return env

def play_bundle(directory, env, api, name, code, signer):
    # Direct APK codes are even; reserve the next odd code for Play so direct
    # customers can move to Play without downgrading or uninstalling.
    require(code % 2 == 0 and code < 2100000000, "reserve adjacent Play version code")
    subprocess.run(["bash","scripts/bootstrap_android.sh","--play"],cwd=ROOT,env=env,check=True)
    bundle=ROOT/"build/app/outputs/bundle/customerRelease/app-customer-release.aab"
    bundle.unlink(missing_ok=True)
    subprocess.run(["flutter","build","appbundle","--release","--flavor","customer",
                    "-t","lib/main_customer.dart","--build-number",str(code+1),
                    "--dart-define=TANDO_PLAY_BUILD=true","--dart-define=TANDO_API_ORIGIN="+api],
                   cwd=ROOT,env=env,check=True)
    # Check the release bundle itself; never export signing material.
    safe_env={k:v for k,v in env.items() if k not in ("TANDO_SIGNING_STORE","TANDO_SIGNING_PASSWORD")}
    subprocess.run([sys.executable,str(ROOT/"scripts/verify_play_bundle.py"),str(bundle)],cwd=ROOT,env=safe_env,check=True)
    subprocess.run(["java",str(ROOT/"scripts/VerifyBundleSigner.java"),str(bundle),signer],
                   cwd=ROOT,env=safe_env,check=True)
    target=directory/"tando-order-play.aab"
    shutil.copyfile(bundle,target)
    return target

def prepare_play(directory):
    """Build a verified AAB without mutating the R2 release channel.

    The Play handoff is independently requested during closed testing;
    existing direct customers continue to receive signed APKs through R2.
    """
    api=api_origin()
    name,code=version()
    require(code % 2 == 0 and code < 2100000000, "reserve adjacent Play version code")
    subprocess.run([sys.executable,str(ROOT/"scripts/configure_firebase.py"),"customer"],cwd=ROOT,check=True)
    key,password,signer=restore("customer",directory)
    play=play_bundle(directory,build_env(key,password),api,name,code,signer)
    # The authenticated readiness request rechecks actor and exact main.
    # Recheck Worker publish gates after the long build, before exporting.
    require_publish_ready(verify_production(),"customer")
    output=ROOT/"build"/"play-release"
    output.mkdir(parents=True,exist_ok=False)
    shutil.copyfile(play,output/"tando-order-play.aab")
    require(digest(output/"tando-order-play.aab")==digest(play),"Play handoff copy mismatch")
    (output/"receipt.json").write_text(json.dumps({
        "packageName":PACKAGES["customer"],"versionName":name,"versionCode":code+1,
        "signerSha256":signer,"sha256":digest(play),"sourceSha":os.environ["GITHUB_SHA"]}))
    print("Verified Play bundle ready for artifact upload")

def publish(ch,directory):
    require(not (ROOT/"android/app/tando-play-build").exists(),"restore direct Android scaffold before APK release")
    api=api_origin()
    name,code=version()
    if code >= 5:
        subprocess.run([sys.executable, str(ROOT / "scripts/configure_firebase.py"), ch], cwd=ROOT, check=True)
    minimum=int(os.environ["MIN_SUPPORTED_VERSION_CODE"])
    notes=os.environ["RELEASE_NOTES"]
    require(0<minimum<=code and 0<len(notes)<=2000,"invalid release notes/min version")
    key,password,signer=restore(ch,directory)
    env=build_env(key,password)
    subprocess.run(["flutter","build","apk","--release","--flavor",ch,
                    "-t",f"lib/main_{ch}.dart","--dart-define=TANDO_API_ORIGIN="+api],cwd=ROOT,env=env,check=True)
    apk=ROOT/f"build/app/outputs/flutter-apk/app-{ch}-release.apk"
    require(apk.is_file() and 0<apk.stat().st_size<=MAX_APK,"APK size outside limit")
    try:
        verify_apk(apk,ch,name,code,signer)
    except RuntimeError as exc:
        if str(exc) != "APK signer mismatch":
            raise
        print("Gradle signer differs; final-signing with the existing durable certificate")
        apk = sign_with_durable_key(apk,key,password,directory)
        # Mandatory independent verification: never upload an unapproved signer.
        verify_apk(apk,ch,name,code,signer)
    size=apk.stat().st_size
    sha=digest(apk)
    prefix=f"/internal/v1/{ch}/releases/{code}"
    request("PUT",prefix+"/apk",upload=apk,sha=sha,expected=(200,201))
    readback=directory/"readback.apk"
    require(request("GET",prefix+"/apk",download=readback)==size and digest(readback)==sha,
            "private R2 readback mismatch")
    verify_apk(readback,ch,name,code,signer)
    manifest={"schema":1,"app":ch,"channel":ch,"packageName":PACKAGES[ch],
        "versionCode":code,"versionName":name,"minSupportedVersionCode":minimum,
        "size":size,"sha256":sha,"signerSha256":signer,
        "objectKey":f"{ch}/releases/{code}/tando-{ch}.apk","notes":notes,
        "releasedAt":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")}
    request("POST",prefix+"/promote",payload=manifest)
    latest=request("GET",f"/v1/apps/{ch}/latest",public=True)
    require(all(latest.get(k)==v for k,v in manifest.items()),"public manifest smoke failed")
    public_apk=directory/"public.apk"
    require(request("GET",f"/v1/apps/{ch}/install.apk",download=public_apk,public=True)==size
            and digest(public_apk)==sha,"public install smoke failed")
    print(json.dumps(manifest,ensure_ascii=False))

def verify_production():
    result = request("GET", "/internal/v1/verify")
    require(isinstance(result,dict) and result.get("ok") is True, "invalid verification response")
    require(result.get("wrapKeysReady") is True, "Worker wrap key configuration invalid")
    initialized = result.get("signingInitialized")
    require(isinstance(initialized,dict) and set(initialized) == set(PACKAGES)
            and all(type(v) is bool for v in initialized.values()), "invalid signing readiness response")
    require(type(result.get("bootstrapEnabled")) is bool and type(result.get("publishEnabled")) is bool
            and type(result.get("gatesValid")) is bool,
            "invalid Worker gate response")
    publish_channels = result.get("publishChannels")
    require(isinstance(publish_channels,dict) and set(publish_channels) == set(PACKAGES)
            and all(type(v) is bool for v in publish_channels.values()),
            "invalid Worker channel publish scope")
    source = result.get("oidcKeySource")
    require(source in ("live","snapshot"), "invalid OIDC key source response")
    print("OIDC verified; wrap keys valid and distinct; key source=" + source)
    print("Worker bootstrap=" + str(result["bootstrapEnabled"]).lower()
          + " publish=" + str(result["publishEnabled"]).lower()
          + " gates_valid=" + str(result["gatesValid"]).lower())
    print("Signing initialized: admin=" + str(initialized["admin"]).lower()
          + " customer=" + str(initialized["customer"]).lower())
    print("Publish scope: admin=" + str(publish_channels["admin"]).lower()
          + " customer=" + str(publish_channels["customer"]).lower())
    return result

def require_publish_ready(status,ch):
    require(status["gatesValid"] and status["publishEnabled"] and
            not status["bootstrapEnabled"] and status["publishChannels"][ch] and
            status["signingInitialized"][ch],
            "Worker publish gate, channel scope or signing not ready")

def main():
    ch,operation=os.environ["CHANNEL"],os.environ["OPERATION"]
    phase=os.environ.get("RELEASE_PHASE","apk")
    require(phase=="apk" or (phase=="play" and ch=="customer" and operation=="publish"),
            "invalid release phase")
    require(ch in PACKAGES and operation in ("verify","bootstrap","publish"),"invalid operation")
    require(os.environ.get("GITHUB_REF")=="refs/heads/main"
            and os.environ.get("GITHUB_EVENT_NAME") in ("workflow_dispatch", "issue_comment")
            and os.environ.get("GITHUB_REPOSITORY")=="doduytan750-arch/tando"
            and re.fullmatch(r"[1-9][0-9]*",os.environ.get("GITHUB_ACTOR_ID","")) is not None
            and os.environ.get("GITHUB_RUN_ATTEMPT")=="1","release context rejected")
    require(os.environ["CONFIRM"]==operation.upper()+"-"+ch,"explicit confirmation required")
    if os.environ.get("GITHUB_EVENT_NAME") == "issue_comment":
        require(operation == "publish" and phase == "apk" and ch == issue_channel(),
                "issue command channel/operation mismatch")
    if operation != "verify":
        enabled, disabled = ("BOOTSTRAP_ENABLED","PUBLISH_ENABLED") if operation=="bootstrap" else ("PUBLISH_ENABLED","BOOTSTRAP_ENABLED")
        require(os.environ.get(enabled)=="true" and os.environ.get(disabled)=="false",
                "production operation disabled or conflicting GitHub gates")
    origin()
    status = verify_production()
    if operation == "verify":
        return
    require(status["gatesValid"], "Worker production gates invalid or conflicting")
    if operation == "bootstrap":
        require(status["bootstrapEnabled"] and not status["publishEnabled"], "Worker bootstrap gate disabled or publish enabled")
        require(not status["signingInitialized"][ch], "signing already initialized; do not regenerate")
    else:
        require_publish_ready(status,ch)
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="tando-apk-",dir=os.environ["RUNNER_TEMP"]) as tmp:
        directory=pathlib.Path(tmp)
        if operation=="bootstrap":
            bootstrap(ch,directory)
        elif phase=="play":
            prepare_play(directory)
        else:
            publish(ch,directory)

if __name__=="__main__":
    try:
        main()
    except Exception as exc:
        # Do not print arbitrary exception text/response content that could contain key material.
        if type(exc) is RuntimeError:
            print("Release failed:",str(exc))
        else:
            print("Release failed:",type(exc).__name__)
        raise SystemExit(1)
