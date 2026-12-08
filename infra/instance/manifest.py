"""Strict non-secret instance and platform configuration, independent of a provider SDK.

LOT 01 keeps legacy production paths locked. Matching a manifest is necessary,
not sufficient, to authorize a future production job. The trusted policy must
come from a protected deployment environment, never a PR, checkout, or event.
"""
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
LEGACY = (
    "doduytan750-arch", "1477542537", "362975011",
    "tan-do-tando", "tando-9835a", "tando-release-vn",
    "ik5uf7pptx22qo81b0vzfr2e", "5ee87140bed4c1c37a2f66dfee6436eb",
    "vn.tando.", "tando-catalog", "tando-apk", "tando-product",
    "tando-app", "tando-order", "tando-sales", "tando-web-4kk",
)
PACKAGE = r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){2,}"
HOST_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
NAME = r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}"
SLUG = r"[a-z][a-z0-9-]{1,62}"
FIREBASE_APP = r"1:[0-9]{5,20}:android:[a-f0-9]{8,64}"
REPO_KEYS = {"fullName", "id", "ownerId", "ownerType", "releaseActorId", "issue"}
BACKEND_KEYS = {"prismaProjectId", "prismaServiceId", "apiOrigin", "tursoUrl", "neonAuthUrl"}
CLOUDFLARE_KEYS = {"accountId", "pagesProject", "pagesOrigin", "imageWorker", "imageOrigin", "imageBucket",
                   "releaseWorker", "releaseOrigin", "releaseBucket"}
ADMIN_KEYS = {"applicationId", "signerSha256", "firebaseProjectId", "firebaseAppId"}
CONNECTOR_KEYS = {"protocolVersion", "enabled", "origin"}
CUSTOMER_KEYS = {"applicationId", "releaseRepository", "distribution", "playReleaseEnabled", "signerSha256", "uploadSignerSha256",
                 "firebaseProjectId", "firebaseAppId", "resolverOrigin", "relayOrigin"}


def require(ok, field):
    if not ok:
        # Never include a rejected value (it may accidentally contain a secret).
        raise ValueError("Invalid or untrusted instance field: " + field)


def load_json(path):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, "duplicate JSON key")
            result[key] = value
        return result
    return json.loads(Path(path).read_text(encoding="utf-8"), object_pairs_hook=unique)


def keys(value, expected, field):
    require(isinstance(value, dict) and set(value) == expected, field)


def positive(value, field, complete):
    require((value is None and not complete) or (type(value) is int and value > 0), field)


def string(value, pattern, field, complete):
    if value is None and not complete:
        return
    require(isinstance(value, str) and len(value) <= 256 and re.fullmatch(pattern, value) is not None
            and not any(old in value.lower() for old in LEGACY), field)


def url(value, scheme, field, complete, *, allow_path=False):
    if value is None and not complete:
        return
    require(isinstance(value, str) and len(value) <= 512 and value.startswith(scheme + "://") and
            not any(old in value.lower() for old in LEGACY), field)
    require(not any(c.isspace() or ord(c) < 32 for c in value) and "\\" not in value, field)
    try:
        p = urlsplit(value)
        host = p.hostname or ""
        labels = host.split(".")
        require(p.scheme == scheme and p.netloc == host and p.username is None and p.password is None
                and not p.query and not p.fragment and "?" not in value and "#" not in value
                and len(labels) >= 2 and len(host) <= 253
                and all(re.fullmatch(HOST_LABEL, label) for label in labels)
                and re.match(r"^[a-z]", labels[-1]) is not None
                and labels[-1] not in {"localhost", "local", "internal", "test"}
                and (allow_path and re.fullmatch(r"(?:/[A-Za-z0-9_.~-]+)*/?", p.path) is not None
                     or not allow_path and p.path == "")
                and not any(part in {".", ".."} for part in p.path.split("/")), field)
    except (ValueError, UnicodeError):
        raise ValueError("Invalid or untrusted instance field: " + field) from None


def repository(value, complete, *, issue=True):
    keys(value, REPO_KEYS if issue else REPO_KEYS - {"issue"}, "repository")
    string(value["fullName"], r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}",
           "repository.fullName", complete)
    for field in ("id", "ownerId", "releaseActorId", "issue") if issue else ("id", "ownerId", "releaseActorId"):
        positive(value[field], "repository." + field, complete)
    kind, owner, actor = value["ownerType"], value["ownerId"], value["releaseActorId"]
    require((kind is None and not complete) or kind in ("User", "Organization"), "repository.ownerType")
    if owner is not None and actor is not None:
        require(kind == "User" and owner == actor or kind == "Organization" and owner != actor,
                "explicit human release actor")
    require(value["id"] != 1477542537 and owner != 362975011 and actor != 362975011,
            "repository legacy identity")


def validate_instance(m, *, complete=False):
    keys(m, {"schemaVersion", "instanceId", "displayName", "productionEnabled", "repository",
             "backend", "cloudflare", "admin", "connector"}, "manifest")
    require(type(m["schemaVersion"]) is int and m["schemaVersion"] == 1, "schemaVersion")
    require(type(m["productionEnabled"]) is bool, "productionEnabled")
    complete = complete or m["productionEnabled"]
    string(m["instanceId"], SLUG, "instanceId", complete)
    name = m["displayName"]
    require((name is None and not complete) or
            (isinstance(name, str) and 1 <= len(name.strip()) <= 80 and
             all(ord(c) >= 32 for c in name) and not any(x in name.lower() for x in ("tân đô", "tando"))),
            "displayName")
    repository(m["repository"], complete)
    b = m["backend"]
    keys(b, BACKEND_KEYS, "backend")
    for field in ("prismaProjectId", "prismaServiceId"):
        string(b[field], NAME, "backend." + field, complete)
    url(b["apiOrigin"], "https", "backend.apiOrigin", complete)
    url(b["tursoUrl"], "libsql", "backend.tursoUrl", complete)
    if b["tursoUrl"] is not None:
        require(urlsplit(b["tursoUrl"]).hostname.endswith(".turso.io"), "backend.tursoUrl provider")
    url(b["neonAuthUrl"], "https", "backend.neonAuthUrl", complete, allow_path=True)
    c = m["cloudflare"]
    keys(c, CLOUDFLARE_KEYS, "cloudflare")
    string(c["accountId"], r"[a-f0-9]{32}", "cloudflare.accountId", complete)
    for field in ("pagesProject", "imageWorker", "imageBucket", "releaseWorker", "releaseBucket"):
        string(c[field], SLUG, "cloudflare." + field, complete)
    for field in ("pagesOrigin", "imageOrigin", "releaseOrigin"):
        url(c[field], "https", "cloudflare." + field, complete)
    for pair in (("imageBucket", "releaseBucket"), ("imageWorker", "releaseWorker"),
                 ("imageOrigin", "releaseOrigin")):
        a, z = (c[field] for field in pair)
        require(a is None or z is None or a != z, "cloudflare distinct resources")
    a = m["admin"]
    keys(a, ADMIN_KEYS, "admin")
    string(a["applicationId"], PACKAGE, "admin.applicationId", complete)
    require(a["applicationId"] not in {"vn.fbmn.order", "vn.fbmn.control"}, "admin reserved applicationId")
    string(a["signerSha256"], r"[a-f0-9]{64}", "admin.signerSha256", complete)
    string(a["firebaseProjectId"], SLUG, "admin.firebaseProjectId", complete)
    string(a["firebaseAppId"], FIREBASE_APP, "admin.firebaseAppId", complete)
    cn = m["connector"]
    keys(cn, CONNECTOR_KEYS, "connector")
    require(type(cn["protocolVersion"]) is int and cn["protocolVersion"] == 1
            and type(cn["enabled"]) is bool, "connector version/flag")
    url(cn["origin"], "https", "connector.origin", complete or cn["enabled"])
    require(not m["productionEnabled"] or cn["enabled"], "production requires Connector")
    return m


def validate_platform(p, *, complete=False):
    keys(p, {"schemaVersion", "customer", "control"}, "platform")
    require(type(p["schemaVersion"]) is int and p["schemaVersion"] == 1, "platform.schemaVersion")
    c = p["customer"]
    keys(c, CUSTOMER_KEYS, "customer")
    require(c["applicationId"] == "vn.fbmn.order" and c["distribution"] == "google-play"
            and type(c["playReleaseEnabled"]) is bool, "customer release identity")
    complete = complete or c["playReleaseEnabled"]
    repository(c["releaseRepository"], True, issue=False)
    require(c["releaseRepository"] == {"fullName": "milktea-cus/FBMN-Order", "id": 1487165614,
            "ownerId": 301684921, "ownerType": "User", "releaseActorId": 301684921},
            "canonical Customer repository identity")
    string(c["signerSha256"], r"[a-f0-9]{64}", "customer.signerSha256", complete)
    string(c["uploadSignerSha256"], r"[a-f0-9]{64}", "customer.uploadSignerSha256", complete)
    string(c["firebaseProjectId"], SLUG, "customer.firebaseProjectId", complete)
    string(c["firebaseAppId"], FIREBASE_APP, "customer.firebaseAppId", complete)
    url(c["resolverOrigin"], "https", "customer.resolverOrigin", complete)
    url(c["relayOrigin"], "https", "customer.relayOrigin", complete)
    control = p["control"]
    keys(control, {"applicationId", "origin"}, "control")
    require(control["applicationId"] == "vn.fbmn.control", "control applicationId")
    url(control["origin"], "https", "control.origin", complete)
    return p


def validate_pair(a, b, platform):
    """Provisioning-time comparison; the Control registry must also enforce
    uniqueness across *all* instances (not just a pair)."""
    validate_instance(a, complete=True)
    validate_instance(b, complete=True)
    validate_platform(platform)
    require(a["instanceId"] != b["instanceId"], "instanceId collision")
    require(a["repository"]["id"] != b["repository"]["id"] and
            a["repository"]["fullName"].lower() != b["repository"]["fullName"].lower(),
            "repository collision")
    for section, fields in (
        ("backend", ("prismaProjectId", "prismaServiceId", "apiOrigin", "tursoUrl", "neonAuthUrl")),
        ("admin", ("applicationId", "signerSha256", "firebaseProjectId", "firebaseAppId")),
    ):
        for field in fields:
            require(a[section][field] != b[section][field], section + "." + field + " collision")
    # Auth URLs include a path; compare their HTTPS origins across both fields.
    def backend_origins(instance):
        return {urlsplit(instance["backend"][field]).netloc for field in ("apiOrigin", "neonAuthUrl")}
    require(not backend_origins(a) & backend_origins(b), "backend API/auth origin collision")
    ca, cb = a["cloudflare"], b["cloudflare"]
    for field in ("pagesOrigin", "imageOrigin", "releaseOrigin"):
        require(ca[field] != cb[field], "cloudflare." + field + " collision")
    if ca["accountId"] == cb["accountId"]:
        require(ca["pagesProject"] != cb["pagesProject"] and
                not {ca["imageWorker"], ca["releaseWorker"]} & {cb["imageWorker"], cb["releaseWorker"]} and
                not {ca["imageBucket"], ca["releaseBucket"]} & {cb["imageBucket"], cb["releaseBucket"]},
                "cloudflare shared-account resource collision")
    for m in (a, b):
        for field in ("firebaseProjectId", "firebaseAppId", "signerSha256"):
            require(m["admin"][field] != platform["customer"][field], "admin/customer " + field + " collision")
        require(m["admin"]["signerSha256"] != platform["customer"]["uploadSignerSha256"], "Admin/Play upload signer collision")


def match_trusted_target(manifest, trusted, env):
    """Pure preflight. Trusted must originate from independently protected config."""
    validate_instance(manifest, complete=True)
    validate_instance(trusted, complete=True)
    require(manifest == trusted and manifest["productionEnabled"], "production policy mismatch or disabled")
    repo = trusted["repository"]
    require(env.get("GITHUB_REPOSITORY") == repo["fullName"] and
            env.get("GITHUB_REPOSITORY_ID") == str(repo["id"]) and
            env.get("GITHUB_REPOSITORY_OWNER_ID") == str(repo["ownerId"]) and
            env.get("GITHUB_REF") == "refs/heads/main" and
            not env.get("GITHUB_HEAD_REF") and env.get("GITHUB_RUN_ATTEMPT") == "1" and
            re.fullmatch(r"[a-f0-9]{40}", env.get("GITHUB_SHA", "")) is not None,
            "trusted repository context")
    return repo


def authorize_instance_issue(manifest, trusted, env, event, command):
    repo = match_trusted_target(manifest, trusted, env)
    require(command in {"/deploy production", "/deploy web production", "/apk publish admin", "/turso inspect"},
            "command allowlist")
    require(env.get("GITHUB_EVENT_NAME") == "issue_comment" and
            env.get("GITHUB_ACTOR_ID") == str(repo["releaseActorId"]) and event.get("action") == "created",
            "owner issue command")
    r, issue, comment = (event.get(k) or {} for k in ("repository", "issue", "comment"))
    require(r.get("id") == repo["id"] and r.get("full_name") == repo["fullName"]
            and (r.get("owner") or {}).get("id") == repo["ownerId"]
            and (r.get("owner") or {}).get("type") == repo["ownerType"] and r.get("default_branch") == "main"
            and issue.get("number") == repo["issue"] and issue.get("state") == "open"
            and "pull_request" not in issue and
            comment.get("body") == command + " " + env["GITHUB_SHA"],
            "exact instance issue and SHA")
    for user in (comment.get("user") or {}, event.get("sender") or {}):
        require(user.get("id") == repo["releaseActorId"] and user.get("login") == env.get("GITHUB_ACTOR")
                and user.get("type") == "User", "human owner author")
    return env["GITHUB_SHA"]


def authorize_customer_repository(platform, trusted_platform, env):
    validate_platform(platform, complete=True)
    validate_platform(trusted_platform, complete=True)
    require(platform == trusted_platform and platform["customer"]["playReleaseEnabled"],
            "Customer protected release policy")
    r = trusted_platform["customer"]["releaseRepository"]
    require(env.get("GITHUB_REPOSITORY") == r["fullName"] and
            env.get("GITHUB_REPOSITORY_ID") == str(r["id"]) and
            env.get("GITHUB_REPOSITORY_OWNER_ID") == str(r["ownerId"]) and
            env.get("GITHUB_ACTOR_ID") == str(r["releaseActorId"]) and
            env.get("GITHUB_EVENT_NAME") == "workflow_dispatch" and
            env.get("GITHUB_REF") == "refs/heads/main" and not env.get("GITHUB_HEAD_REF") and
            env.get("GITHUB_RUN_ATTEMPT") == "1" and
            re.fullmatch(r"[a-f0-9]{40}", env.get("GITHUB_SHA", "")) is not None,
            "canonical Customer release repository")


if __name__ == "__main__":
    validate_instance(load_json(ROOT / "config/instance.json"))
    validate_instance(load_json(ROOT / "config/instance.example.json"))
    validate_platform(load_json(ROOT / "config/platform.json"))
    print("Non-secret FBMN configuration valid; this is not production authorization.")
