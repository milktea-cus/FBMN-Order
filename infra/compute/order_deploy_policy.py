#!/usr/bin/env python3
"""Authorize only the exact reviewed Order production command or read-only check."""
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

def need(ok, code):
    if not ok:
        raise ValueError(code)

def authorize(env, event, get=api):
    sha = env.get("GITHUB_SHA", "")
    actor = env.get("GITHUB_ACTOR", "")
    need(re.fullmatch(r"[a-f0-9]{40}", sha) and env.get("GITHUB_REPOSITORY") == REPO
         and env.get("GITHUB_REPOSITORY_ID") == "1487165614"
         and env.get("GITHUB_REPOSITORY_OWNER_ID") == env.get("GITHUB_ACTOR_ID") == "301684921"
         and env.get("GITHUB_REF") == "refs/heads/main" and not env.get("GITHUB_HEAD_REF")
         and env.get("GITHUB_RUN_ATTEMPT") == "1" and env.get("GITHUB_EVENT_NAME") == "issue_comment",
         "owner_context")
    issue, comment, repo = (event.get(k) or {} for k in ("issue", "comment", "repository"))
    need(event.get("action") == "created" and repo.get("id") == 1487165614
         and repo.get("full_name") == REPO and repo.get("default_branch") == "main"
         and issue.get("number") == 2 and issue.get("state") == "open" and "pull_request" not in issue
         and all(u.get("id") == 301684921 and u.get("type") == "User" and u.get("login") == actor
                 for u in (event.get("sender") or {}, comment.get("user") or {})), "owner_command")
    mode = next((m for m in ("check", "deploy") if comment.get("body") == "/" + m + " fbmn order " + sha), None)
    need(mode is not None, "owner_command")
    instance = validate_instance(load_json(ROOT / "config/instance.json"), complete=True)
    platform = validate_platform(load_json(ROOT / "config/platform.json"))
    contract = load_json(ROOT / "infra/apk-release/signing-contract.json")
    trusted = verify_environment("repos/" + REPO, "fbmn-instance-production", get)
    # Reuse the independently protected exact commissioning target compatibility.
    # No general production unlock, no replacement service/database, no signer action.
    verify_commissioned_instance(instance, platform, trusted, contract)
    p = load_json(ROOT / "infra/compute/production/order-handoff-target.json")
    b, c = instance["backend"], instance["cloudflare"]
    need(b["prismaProjectId"] == p["projectId"].removeprefix("proj_")
         and b["prismaServiceId"] == p["serviceId"] and b["apiOrigin"] == p["origin"]
         and b["tursoUrl"] == p["database"] and b["neonAuthUrl"] == p["neon"]
         and c["pagesOrigin"] == p["pages"] and c["imageOrigin"] == p["image"]
         and platform["control"]["origin"] == p["control"] and platform["customer"]["relayOrigin"] == p["relay"],
         "order_target")
    proof = verify_reviewed_main(instance["repository"], env, instance["admin"]["applicationId"], get)
    return {"sha": sha, "mode": mode, "serviceId": p["serviceId"], "projectId": p["projectId"],
            "database": p["database"], "runId": env.get("GITHUB_RUN_ID", ""), **proof}

if __name__ == "__main__":
    try:
        proof = authorize(os.environ, load_json(os.environ["GITHUB_EVENT_PATH"]))
        need(re.fullmatch(r"[1-9][0-9]{0,19}", proof["runId"]), "run_identity")
        (Path(os.environ["RUNNER_TEMP"]) / "fbmn-order-deploy-proof.json").write_text(json.dumps(proof))
        print("FBMN Order exact reviewed production policy verified")
    except Exception:
        print("FBMN Order production policy refused", file=sys.stderr)
        sys.exit(1)
