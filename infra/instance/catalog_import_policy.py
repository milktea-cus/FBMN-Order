"""Narrow owner-authorized data maintenance, separate from deploy/release."""
import json
import os
import re
from pathlib import Path
from manifest import require, load_json, validate_instance, ROOT
from release_policy import verify_environment, verify_reviewed_main, api

REPO = "milktea-cus/FBMN-Order"
RID = 1487165614
OWNER = 301684921
TARGET = "libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io"

def verify(env, event, get=api):
    sha = env.get("GITHUB_SHA", "")
    require(re.fullmatch(r"[a-f0-9]{40}", sha) is not None
            and env.get("GITHUB_REPOSITORY") == REPO
            and env.get("GITHUB_REPOSITORY_ID") == str(RID)
            and env.get("GITHUB_REPOSITORY_OWNER_ID") == str(OWNER)
            and env.get("GITHUB_ACTOR_ID") == str(OWNER)
            and env.get("GITHUB_EVENT_NAME") == "issue_comment"
            and env.get("GITHUB_REF") == "refs/heads/main"
            and not env.get("GITHUB_HEAD_REF")
            and env.get("GITHUB_RUN_ATTEMPT") == "1", "catalog context")
    repo, issue, comment = (event.get(k) or {} for k in ("repository", "issue", "comment"))
    require(event.get("action") == "created" and repo.get("id") == RID
            and repo.get("full_name") == REPO and repo.get("default_branch") == "main"
            and repo.get("owner", {}).get("id") == OWNER
            and issue.get("number") == 2 and issue.get("state") == "open"
            and "pull_request" not in issue, "catalog issue")
    for actor in (event.get("sender") or {}, comment.get("user") or {}):
        require(actor.get("id") == OWNER and actor.get("type") == "User"
                and actor.get("login") == env.get("GITHUB_ACTOR"), "catalog actor")
    match = re.fullmatch(r"/catalog (check|publish) " + sha + r" ([a-f0-9]{64})", comment.get("body") or "")
    require(match is not None, "catalog command")
    manifest = load_json(ROOT / "config/instance.json")
    validate_instance(manifest)
    r = manifest["repository"]
    require(manifest["instanceId"] == "fbmn-order" and r["fullName"] == REPO
            and r["id"] == RID and r["ownerId"] == OWNER and r["issue"] == 2
            and r["releaseActorId"] == OWNER and manifest["backend"]["tursoUrl"] == TARGET,
            "catalog instance")
    # A check uses a distinct main-only environment containing no write credentials.
    # Verify that it actually exists with the exact branch restriction (GitHub can
    # otherwise auto-create an unrestricted environment when a job references it).
    if match[1] == "check":
        path = "repos/" + REPO + "/environments/fbmn-catalog-read"
        reader = get(path)
        protection = reader.get("deployment_branch_policy") or {}
        require(reader.get("name") == "fbmn-catalog-read"
                and type(reader.get("id")) is int and reader["id"] > 0
                and protection.get("custom_branch_policies") is True
                and protection.get("protected_branches") is False, "catalog read environment")
        branches = get(path + "/deployment-branch-policies?per_page=100")
        entries = branches.get("branch_policies", [])
        require(branches.get("total_count") == 1 and len(entries) == 1
                and entries[0].get("name") == "main"
                and entries[0].get("type", "branch") == "branch", "catalog read branch")
    policy = verify_environment("repos/" + REPO, "fbmn-instance-production", get)
    t = policy.get("target") or {}
    # This narrow maintenance command does not change the release-enabled
    # flag, authorize API deployment or select any caller-supplied database.
    require(t.get("instanceId") == manifest["instanceId"]
            and t.get("repository") == r
            and (t.get("backend") or {}).get("tursoUrl") == TARGET
            and (policy.get("inventory") or {}).get("turso") == {"url": TARGET},
            "catalog protected target")
    verify_reviewed_main(r, env, manifest["admin"]["applicationId"], get)
    return {"mode": match[1], "digest": match[2]}

if __name__ == "__main__":
    try:
        print(json.dumps(verify(os.environ, json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()))))
    except Exception:
        raise SystemExit("FBMN catalog policy refused")
