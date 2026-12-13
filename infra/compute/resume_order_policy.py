#!/usr/bin/env python3
"""Order-only resume of the exact successful catalog-schema rollout."""
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "infra/instance"))
from release_policy import api, verify_environment, verify_reviewed_main, inventory
from manifest import load_json, validate_instance

REPO = "milktea-cus/FBMN-Order"
VERSION = "cpv_bshfnqdwe3vafvfu2owdkga7"
SOURCE = "0ae9b50970a3b0c7f1c35f83a655bac3abc5b485"
SERVICE = "cps_mzp3zeom4lzm4lze5j4c71y3"
PROJECT = "ljz0slruw02mndemnp92loz2"
ORIGIN = "https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build"

def need(ok):
    if not ok:
        raise ValueError("resume_policy_mismatch")

def authorize(env, event, get=api):
    sha = env.get("GITHUB_SHA", "")
    actor = env.get("GITHUB_ACTOR", "")
    need(re.fullmatch(r"[a-f0-9]{40}", sha) and
         env.get("GITHUB_REPOSITORY") == REPO and env.get("GITHUB_REPOSITORY_ID") == "1487165614" and
         env.get("GITHUB_REPOSITORY_OWNER_ID") == env.get("GITHUB_ACTOR_ID") == "301684921" and
         env.get("GITHUB_REF") == "refs/heads/main" and not env.get("GITHUB_HEAD_REF") and
         env.get("GITHUB_RUN_ATTEMPT") == "1" and env.get("GITHUB_EVENT_NAME") == "issue_comment")
    issue, comment, repo = (event.get(k) or {} for k in ("issue", "comment", "repository"))
    need(event.get("action") == "created" and repo.get("id") == 1487165614 and
         repo.get("full_name") == REPO and repo.get("default_branch") == "main" and
         issue.get("number") == 2 and issue.get("state") == "open" and "pull_request" not in issue and
         comment.get("body") == "/resume fbmn order " + sha + " " + VERSION and
         all(u.get("id") == 301684921 and u.get("type") == "User" and u.get("login") == actor
             for u in (event.get("sender") or {}, comment.get("user") or {})))
    instance = validate_instance(load_json(ROOT / "config/instance.json"))
    backend = instance["backend"]
    need(instance["instanceId"] == "fbmn-order" and instance["repository"]["id"] == 1487165614 and
         backend["prismaProjectId"] == PROJECT and backend["prismaServiceId"] == SERVICE and
         backend["apiOrigin"] == ORIGIN)
    prefix = "repos/" + REPO
    trusted = verify_environment(prefix, "fbmn-instance-production", get)
    old = validate_instance(trusted["target"])
    # The original protected target reserved a null API origin until
    # commissioning. All non-origin backend fields must still match exactly.
    need(old["repository"] == instance["repository"] and old["instanceId"] == instance["instanceId"] and
         old["backend"]["apiOrigin"] in (None, ORIGIN) and
         {**old["backend"], "apiOrigin": ORIGIN} == backend and
         trusted["inventory"]["prisma"] == inventory(old)["prisma"] and
         trusted["inventory"]["turso"] == inventory(instance)["turso"])
    verify_reviewed_main(instance["repository"], env, instance["admin"]["applicationId"], get)
    compared = get(prefix + "/compare/" + SOURCE + "..." + sha)
    files = compared.get("files")
    need(compared.get("status") in ("ahead", "identical") and
         compared.get("merge_base_commit", {}).get("sha") == SOURCE and
         compared.get("total_commits", 10000) <= 250 and isinstance(files, list) and len(files) < 300 and
         not any(str(f.get(k, "")).startswith("backend/") for f in files
                 for k in ("filename", "previous_filename")))
    return {"sha": sha, "version": VERSION, "source": SOURCE, "serviceId": SERVICE}

if __name__ == "__main__":
    try:
        proof = authorize(os.environ, load_json(os.environ["GITHUB_EVENT_PATH"]))
        (Path(os.environ["RUNNER_TEMP"]) / "fbmn-order-resume-proof.json").write_text(json.dumps(proof))
        print("FBMN Order exact reviewed recovery authorized")
    except Exception:
        print("FBMN Order recovery policy refused", file=sys.stderr)
        sys.exit(1)
