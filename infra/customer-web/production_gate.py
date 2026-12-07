#!/usr/bin/env python3
"""Owner-only production Pages command, after matching reviewed API rollout."""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "compute"))
from gate import api, event_authorization, verify_release, verify_compatible_api, verify_ci_jobs, require, REPO, REPO_ID, OWNER_ID

def expected_push_state(env, event):
    """Only an explicit exact-SHA owner command may authorize paused push."""
    sha = env.get("GITHUB_SHA", "")
    body = (event.get("comment") or {}).get("body")
    return "paused" if body == "/deploy web production " + sha + " paused" else "ready"

def verify_web_release(env, event, get=api):
    state = expected_push_state(env, event)
    suffix = " paused" if state == "paused" else ""
    if env.get("GITHUB_EVENT_NAME") == "workflow_run":
        run = event.get("workflow_run") or {}
        repo = event.get("repository") or {}
        sha = env.get("GITHUB_SHA")
        actor = env.get("GITHUB_ACTOR")
        actor_id = env.get("GITHUB_ACTOR_ID")
        require(env.get("GITHUB_REPOSITORY") == REPO and env.get("GITHUB_REPOSITORY_ID") == str(REPO_ID)
                and env.get("GITHUB_REF") == "refs/heads/main" and env.get("GITHUB_RUN_ATTEMPT") == "1"
                and repo.get("id") == REPO_ID and event.get("action") == "completed"
                and run.get("path") == ".github/workflows/ci.yml" and run.get("event") == "push"
                and run.get("head_branch") == "main" and run.get("head_sha") == sha
                and run.get("conclusion") == "success" and run.get("status") == "completed"
                and str((run.get("actor") or {}).get("id")) == OWNER_ID and actor_id == OWNER_ID
                and type(run.get("id")) is int, "automatic PWA requires owner's completed current main CI")
        jobs = get("repos/" + REPO + "/actions/runs/" + str(run["id"]) + "/jobs?per_page=100").get("jobs", [])
        verify_ci_jobs(jobs)
        if not any(job.get("name") == "customer-web" and job.get("conclusion") == "success" for job in jobs):
            return None
    else:
        sha, actor, actor_id = event_authorization(env, event, command="/deploy web production", require_sha=True, suffix=suffix)
    require(actor_id == OWNER_ID, "Pages production requires repository owner")
    # Automatic publication and manual recovery use the same actual merged
    # PR and exact-main CI checks. No review provider is a deployment gate.
    verify_release(sha, actor, actor_id, get)
    revision = verify_compatible_api(sha, get, schema=True)
    return revision

if __name__ == "__main__":
    try:
        with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
            event = json.load(f)
        revision = verify_web_release(os.environ, event)
        if revision is not None:
            with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as f:
                f.write("TANDO_API_REVISION=" + revision + "\n")
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write("publish=" + ("true" if revision is not None else "false") + "\n")
        print("PWA publication authorized" if revision else "No Customer PWA changes; skip publication")
    except Exception as exc:
        print("Pages production blocked:", str(exc) if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
