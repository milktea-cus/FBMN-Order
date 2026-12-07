#!/usr/bin/env python3
"""Require a main-only production environment and an authorized fresh dispatch."""
import json
import os
import pathlib
import re
import subprocess
import sys

REPO = "doduytan750-arch/tando"
ENVIRONMENT = "apk-production"
OWNER_ID = "362975011"
ISSUE_COMMAND = "/apk publish customer"
ADMIN_ISSUE_COMMAND = "/apk publish admin"
# Reuse the existing production command authorization and exact main CI checks.
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[3] / "infra" / "compute"))
from gate import event_authorization, verify_release

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def protection(env, policies):
    require(env.get("name") == ENVIRONMENT and type(env.get("id")) is int,
            "production environment is missing")
    policy = env.get("deployment_branch_policy") or {}
    require(policy.get("custom_branch_policies") is True and policy.get("protected_branches") is False,
            "custom main-only deployment branch policy required")
    branches = policies.get("branch_policies", [])
    # The REST list/get schema returns id, node_id and name; type is a create
    # parameter and may be absent in responses. Require the exact main pattern,
    # reject an explicit non-branch type if returned, and enforce the actual
    # refs/heads/main in this script, the workflow job and the Worker OIDC check.
    # A tag-only main policy cannot authorize a branch run in GitHub.
    require(policies.get("total_count") == 1 and len(branches) == 1
            and branches[0].get("name") == "main"
            and type(branches[0].get("id")) is int
            and isinstance(branches[0].get("node_id"), str)
            and bool(branches[0]["node_id"])
            and branches[0].get("type", "branch") == "branch",
            "production must have the single exact main deployment policy")
    return env["id"]

def verify_actor(actor_id, permission):
    require(re.fullmatch(r"[1-9][0-9]*", actor_id) is not None,
            "invalid dispatch actor ID")
    user = permission.get("user") or {}
    require(type(user.get("id")) is int and str(user["id"]) == actor_id
            and user.get("type") == "User"
            and permission.get("permission") in ("write", "admin"),
            "dispatch actor must have repository write or admin access")

def api(path):
    # gh uses the job's read-only GITHUB_TOKEN; no credentials are printed.
    result = subprocess.run(["gh", "api", path], capture_output=True, check=True, text=True, timeout=30)
    return json.loads(result.stdout)

def validated_issue_command():
    """Only the repository owner's exact, SHA-bound new Issue #1 comment."""
    require(os.environ.get("GITHUB_ACTOR_ID") == OWNER_ID,
            "APK issue command requires the repository owner")
    with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
        event = json.load(f)
    sha = os.environ.get("GITHUB_SHA", "")
    body = (event.get("comment") or {}).get("body")
    for channel, command in (("customer", ISSUE_COMMAND), ("admin", ADMIN_ISSUE_COMMAND)):
        if body == command + " " + sha:
            return channel, event_authorization(os.environ, event, command=command, require_sha=True)
    raise RuntimeError("exact Customer or Admin publish command required")

def require_issue_command():
    return validated_issue_command()[1]

def issue_channel():
    return validated_issue_command()[0]

def require_current_actor():
    """Query current access, never reuse the dispatch-time permission result."""
    require(os.environ.get("GITHUB_REPOSITORY") == REPO
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_EVENT_NAME") in ("workflow_dispatch", "issue_comment")
            and os.environ.get("GITHUB_RUN_ATTEMPT") == "1",
            "production requires fresh authorized dispatch or issue command on main")
    if os.environ.get("GITHUB_EVENT_NAME") == "issue_comment":
        require_issue_command()
    actor = os.environ.get("GITHUB_ACTOR", "")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}", actor) is not None,
            "invalid dispatch actor")
    verify_actor(os.environ.get("GITHUB_ACTOR_ID", ""),
                 api(f"repos/{REPO}/collaborators/{actor}/permission"))

def verify_operation_enabled(env):
    operation = env.get("OPERATION")
    require(operation in ("verify", "bootstrap", "publish"), "invalid operation")
    if operation != "verify":
        enabled, disabled = (("BOOTSTRAP_ENABLED", "PUBLISH_ENABLED")
                             if operation == "bootstrap"
                             else ("PUBLISH_ENABLED", "BOOTSTRAP_ENABLED"))
        require(env.get(enabled) == "true" and env.get(disabled) == "false",
                "production operation disabled or conflicting GitHub gates")

def verify_dispatch_inputs(env):
    # Match the release runner's static request checks before taking the
    # shared production lock. Issue commands already have exact SHA and
    # channel authorization and supply fixed confirmation/notes.
    operation = env.get("OPERATION")
    channel = env.get("CHANNEL")
    require(operation in ("verify", "bootstrap", "publish")
            and channel in ("admin", "customer"), "invalid operation or channel")
    require(env.get("CONFIRM") == operation.upper() + "-" + channel,
            "explicit confirmation required")
    distribution = env.get("DISTRIBUTION", "r2")
    require(distribution == "r2" or (distribution == "play" and channel == "customer" and operation == "publish"),
            "invalid distribution for channel or operation")
    if operation == "publish" and distribution == "r2":
        # Use the same source-version parser and constraints as the APK
        # publisher. This imports only local Python; no OIDC or network.
        from apk_release import version
        _, code = version()
        try:
            minimum = int(env.get("MIN_SUPPORTED_VERSION_CODE", ""))
        except (TypeError, ValueError) as exc:
            raise RuntimeError("invalid release notes/min version") from exc
        notes = env.get("RELEASE_NOTES", "")
        require(0 < minimum <= code and 0 < len(notes) <= 2000,
                "invalid release notes/min version")

def main(mode):
    require(mode in ("preflight", "authorized"), "invalid production check")
    require(os.environ.get("GITHUB_REPOSITORY") == REPO
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and os.environ.get("GITHUB_EVENT_NAME") in ("workflow_dispatch", "issue_comment")
            and os.environ.get("GITHUB_RUN_ATTEMPT") == "1",
            "production requires fresh authorized dispatch or issue command on main")
    require_current_actor()
    if os.environ.get("GITHUB_EVENT_NAME") == "issue_comment":
        verify_release(*require_issue_command(), get=api)
    prefix = f"repos/{REPO}/environments/{ENVIRONMENT}"
    protection(api(prefix), api(prefix + "/deployment-branch-policies?per_page=100"))
    if mode == "preflight":
        verify_operation_enabled(os.environ)
        if os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch":
            verify_dispatch_inputs(os.environ)
    print("Production main-only policy and authorized release verified")

if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception as exc:
        print("Production blocked:", str(exc) if type(exc) is RuntimeError else type(exc).__name__)
        raise SystemExit(1)
