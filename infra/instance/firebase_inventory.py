"""Read configured Android identities, never authorize a release or call Firebase."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
from urllib.request import Request, HTTPRedirectHandler, build_opener

ROOT = Path(__file__).resolve().parents[2]
CHANNELS = {
    "customer": ("vn.fbmn.order", "fbmn-customer-play-production"),
    "admin": ("vn.fbmn.sales", "fbmn-instance-production"),
}


def context(env, event=None):
    channel = env.get("FBMN_INVENTORY_CHANNEL")
    if (channel not in CHANNELS or env.get("GITHUB_REPOSITORY") != "milktea-cus/FBMN-Order"
            or env.get("GITHUB_REPOSITORY_ID") != "1487165614"
            or env.get("GITHUB_REPOSITORY_OWNER_ID") != "301684921"
            or env.get("GITHUB_ACTOR_ID") != "301684921"
            or env.get("GITHUB_EVENT_NAME") not in {"workflow_dispatch", "issue_comment"}
            or env.get("GITHUB_REF") != "refs/heads/main" or env.get("GITHUB_HEAD_REF")
            or not re.fullmatch(r"[a-f0-9]{40}", env.get("GITHUB_SHA", ""))
            or env.get("FBMN_INVENTORY_ENVIRONMENT") != CHANNELS[channel][1]):
        raise ValueError("Untrusted Firebase inventory context")
    if env.get("GITHUB_EVENT_NAME") == "issue_comment":
        if event is None:
            event = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text(encoding="utf8"))
        comment = event.get("comment") or {}
        repository = event.get("repository") or {}
        if (event.get("action") != "created" or comment.get("body") != "/inspect fbmn firebase " + env["GITHUB_SHA"]
                or repository.get("id") != 1487165614 or repository.get("full_name") != env["GITHUB_REPOSITORY"]
                or repository.get("default_branch") != "main"
                or any((user or {}).get("id") != 301684921 or (user or {}).get("type") != "User"
                       for user in (event.get("sender"), comment.get("user")))):
            raise ValueError("Untrusted Firebase inventory context")
    return channel


def _pairs(pairs):
    out = {}
    for key, value in pairs:
        if key in out or key in {"private_key", "private_key_id", "client_secret", "access_token", "refresh_token"}:
            raise ValueError("Invalid Firebase client configuration")
        out[key] = value
    return out


def inspect_config(raw, channel):
    try:
        if channel not in CHANNELS or not isinstance(raw, str) or not 1 <= len(raw.encode("utf8")) <= 65536:
            raise ValueError()
        data = json.loads(raw, object_pairs_hook=_pairs)
        project = data["project_info"]["project_id"]
        package, environment = CHANNELS[channel]
        clients = [c for c in data["client"] if c["client_info"]["android_client_info"]["package_name"] == package]
        if len(clients) != 1 or re.search(r"tan[-_]?do", project, re.I):
            raise ValueError()
        app_id = clients[0]["client_info"]["mobilesdk_app_id"]
        spec = importlib.util.spec_from_file_location("fbmn_firebase_resources", ROOT / "apps/mobile/scripts/configure_firebase.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        # These expected project/app IDs come from configured client data. This
        # verifies shape/package consistency, NOT independent provider authority.
        module.resources(raw, channel, expected_project=project, expected_package=package, expected_app_id=app_id)
        return {"schemaVersion": 1, "source": "github_environment_client_config", "environment": environment,
                "androidPackage": package, "firebaseProjectId": project, "firebaseAppId": app_id,
                "projectNumber": data["project_info"]["project_number"],
                "configSha256": hashlib.sha256(raw.encode("utf8")).hexdigest(),
                "providerVerified": False, "productionAuthorized": False}
    except Exception:
        raise ValueError("Invalid Firebase client configuration; values omitted") from None


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_config(environment, token, opener=None):
    if environment not in {value[1] for value in CHANNELS.values()} or not token:
        raise ValueError("Environment read credential or scope missing")
    url = ("https://api.github.com/repos/milktea-cus/FBMN-Order/environments/" + environment
           + "/variables/FBMN_FIREBASE_ANDROID_CONFIG")
    request = Request(url, method="GET", headers={"Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"})
    client = opener or build_opener(NoRedirect())
    try:
        with client.open(request, timeout=20) as response:
            raw = response.read(131073)
            if response.status != 200 or len(raw) > 131072:
                raise ValueError()
        value = json.loads(raw)
        if value.get("name") != "FBMN_FIREBASE_ANDROID_CONFIG" or not isinstance(value.get("value"), str):
            raise ValueError()
        return value["value"]
    except Exception:
        raise ValueError("Environment client configuration read failed; values omitted") from None


def main(env, read=read_config):
    # Read the exact environment variable through its API instead of injecting
    # vars.* into a step: the runner would print a non-secret env value verbatim.
    reports = []
    for channel, (_, environment) in CHANNELS.items():
        context({**env, "FBMN_INVENTORY_CHANNEL": channel, "FBMN_INVENTORY_ENVIRONMENT": environment})
        raw = read(environment, env.get("FBMN_POLICY_READ_TOKEN", ""))
        report = inspect_config(raw, channel)
        report["sourceSha"] = env["GITHUB_SHA"]
        reports.append(report)
    if reports[0]["firebaseProjectId"] == reports[1]["firebaseProjectId"]:
        raise ValueError("Admin and Customer Firebase projects must be independent")
    output = json.dumps({"clients": reports, "productionAuthorized": False}, ensure_ascii=True, indent=2)
    print(output)
    if env.get("GITHUB_STEP_SUMMARY"):
        with open(env["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as handle:
            handle.write("# FBMN Firebase client inventory\n\nConfigured public identity only. No FCM call, build, deployment or release.\n\n```json\n" + output + "\n```\n")


if __name__ == "__main__":
    try:
        main(os.environ)
    except Exception:
        print("Firebase client inspection failed. Check environment-read access and the two client configurations; no configuration values were logged.")
        raise SystemExit(1) from None
