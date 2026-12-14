#!/usr/bin/env python3
"""Narrow owner-only production authorization for the existing Order Pages project."""
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "infra/instance"))
sys.path.insert(0, str(ROOT / "apps/mobile/scripts"))
from release_policy import api, verify_environment, verify_reviewed_main
from manifest import load_json, validate_instance, validate_platform
from signer_bootstrap import verify_commissioned_instance

REPO = "milktea-cus/FBMN-Order"
REPO_ID = 1487165614
OWNER_ID = 301684921
ACCOUNT = "e29ec156139b3750d875a9c45ed477ec"
PROJECT = "fbmn-order"
PROJECT_ID = "252f04c0-fd63-4f71-8c42-c904cc97cd46"
ORIGIN = "https://fbmn-order.pages.dev"
API_ORIGIN = "https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build"
IMAGE_ORIGIN = "https://fbmn-order-images.milktea-cus.workers.dev"
PREFIX = "repos/" + REPO
SHA = re.compile(r"[a-f0-9]{40}")
COMMAND = "/deploy web production "

def need(ok, code):
    if not ok:
        raise ValueError(code)

def authorize(env, event, get=api):
    sha = env.get("GITHUB_SHA", "")
    actor = env.get("GITHUB_ACTOR", "")
    need(SHA.fullmatch(sha) and env.get("GITHUB_REPOSITORY") == REPO
         and env.get("GITHUB_REPOSITORY_ID") == str(REPO_ID)
         and env.get("GITHUB_REPOSITORY_OWNER_ID") == env.get("GITHUB_ACTOR_ID") == str(OWNER_ID)
         and env.get("GITHUB_REF") == "refs/heads/main" and not env.get("GITHUB_HEAD_REF")
         and env.get("GITHUB_RUN_ATTEMPT") == "1" and env.get("GITHUB_EVENT_NAME") == "issue_comment",
         "pages_owner_context")
    issue, comment, repo = (event.get(k) or {} for k in ("issue", "comment", "repository"))
    need(event.get("action") == "created" and repo.get("id") == REPO_ID
         and repo.get("full_name") == REPO and repo.get("default_branch") == "main"
         and issue.get("number") == 2 and issue.get("state") == "open"
         and "pull_request" not in issue and comment.get("body") == COMMAND + sha
         and all(u.get("id") == OWNER_ID and u.get("type") == "User" and u.get("login") == actor
                 for u in (event.get("sender") or {}, comment.get("user") or {})), "pages_owner_command")
    instance = validate_instance(load_json(ROOT / "config/instance.json"), complete=True)
    platform = validate_platform(load_json(ROOT / "config/platform.json"))
    trusted = verify_environment(PREFIX, "fbmn-instance-production", get)
    verify_commissioned_instance(instance, platform, trusted, load_json(ROOT / "infra/apk-release/signing-contract.json"))
    c = instance["cloudflare"]
    need(instance["instanceId"] == PROJECT and c["accountId"] == ACCOUNT
         and c["pagesProject"] == PROJECT and c["pagesOrigin"] == ORIGIN
         and c["imageOrigin"] == IMAGE_ORIGIN and instance["backend"]["apiOrigin"] == API_ORIGIN,
         "pages_protected_target")
    proof = verify_reviewed_main(instance["repository"], env, instance["admin"]["applicationId"], get)
    return {"sourceSha": sha, "projectId": PROJECT_ID, **proof}

def current_main(sha, get=api):
    need(get(PREFIX + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
         "pages_main_advanced")

def load_authorization():
    return authorize(os.environ, load_json(os.environ["GITHUB_EVENT_PATH"]))

if __name__ == "__main__":
    try:
        proof = load_authorization()
        (Path(os.environ["RUNNER_TEMP"]) / "fbmn-pages-policy.json").write_text(json.dumps(proof))
        print("FBMN Pages exact reviewed production policy verified")
    except Exception:
        print("FBMN Pages production policy refused", file=sys.stderr)
        sys.exit(1)
