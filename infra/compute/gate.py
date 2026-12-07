#!/usr/bin/env python3
"""Authorize a fresh explicit Issue #1 command against the exact merged main."""
import json
import os
import re
import subprocess
import sys
import urllib.request

REPO = "doduytan750-arch/tando"
REPO_ID = 1477542537
OWNER_ID = "362975011"
CHECKS = {
    "backend", "flutter", "release-infra", "customer-web",
    "android (admin, lib/main_admin.dart, vn.tando.sales)",
    "android (customer, lib/main_customer.dart, vn.tando.order)",
}

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def event_authorization(env, event, *, command="/deploy production", require_sha=False, suffix=""):
    sha = env.get("GITHUB_SHA", "")
    actor = env.get("GITHUB_ACTOR", "")
    actor_id = env.get("GITHUB_ACTOR_ID", "")
    require(env.get("GITHUB_REPOSITORY") == REPO
            and env.get("GITHUB_REPOSITORY_ID") == str(REPO_ID)
            and env.get("GITHUB_EVENT_NAME") == "issue_comment"
            and env.get("GITHUB_REF") == "refs/heads/main"
            and not env.get("GITHUB_HEAD_REF")
            and env.get("GITHUB_RUN_ATTEMPT") == "1"
            and re.fullmatch(r"[0-9a-f]{40}", sha) is not None,
            "fresh comment on default main required")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}", actor) is not None
            and re.fullmatch(r"[1-9][0-9]*", actor_id) is not None,
            "invalid actor")
    repo, issue, comment = (event.get(k) or {} for k in ("repository", "issue", "comment"))
    require(event.get("action") == "created"
            and repo.get("id") == REPO_ID and repo.get("full_name") == REPO
            and repo.get("default_branch") == "main"
            and issue.get("number") == 1 and "pull_request" not in issue
            and issue.get("state") == "open",
            "only a new comment on open Master Plan issue #1 is allowed")
    commands = (command + " " + sha + suffix,) if require_sha else (command, command + " " + sha + suffix)
    require(comment.get("body") in commands, "exact production command and SHA required")
    for user in (comment.get("user") or {}, event.get("sender") or {}):
        require(user.get("login") == actor and str(user.get("id")) == actor_id
                and user.get("type") == "User", "human comment author required")
    return sha, actor, actor_id

def api(path):
    result = subprocess.run(["gh", "api", path], capture_output=True,
                            check=True, text=True, timeout=30)
    return json.loads(result.stdout)

def verify_ci_jobs(jobs):
    # Legacy receipts remain valid; new CI has one stable aggregate that
    # explicitly rejects skipped selected jobs and unexpected build results.
    names = {j.get("name") for j in jobs}
    require(len(names) == len(jobs), "ambiguous main CI jobs")
    if names == CHECKS:
        require(all(j.get("status") == "completed" and j.get("conclusion") == "success" for j in jobs),
                "all required main checks must pass")
        return
    required = {"scope", "ci-result", "release-policy", "backend", "flutter", "customer-web", "release-infra"}
    require(required <= names and names <= required | CHECKS | {"android"},
            "missing scoped main CI checks")
    android = names & {"android", *(name for name in CHECKS if name.startswith("android ("))}
    require(bool(android) and ("android" not in android or len(android) == 1),
            "missing or ambiguous Android scope")
    by_name = {j["name"]: j for j in jobs}
    require(all(j.get("status") == "completed" and j.get("conclusion") in ("success", "skipped") for j in jobs)
            and all(by_name[n]["conclusion"] == "success" for n in ("scope", "ci-result")),
            "all required main checks must pass (scoped CI)")

def verify_main_ci(sha, get=api):
    prefix = "repos/" + REPO
    require(re.fullmatch(r"[0-9a-f]{40}", sha) is not None, "invalid main SHA")
    require(get(prefix + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
            "main advanced; send a new command")
    # The workflow-specific combined head_sha/status filter can omit a completed
    # run. Use the repository's main run list and verify every field locally.
    page = 1
    while True:
        runs = get(prefix + "/actions/runs?branch=main&per_page=100&page=" + str(page))
        entries = runs.get("workflow_runs", [])
        valid = [r for r in entries
                 if r.get("path") == ".github/workflows/ci.yml"
                 and r.get("head_sha") == sha and r.get("head_branch") == "main"
                 and r.get("event") in ("push", "workflow_dispatch")
                 and r.get("status") == "completed" and r.get("conclusion") == "success"]
        if valid or len(entries) < 100:
            break
        page += 1
    require(bool(valid), "exact main CI has not passed")
    jobs = get(prefix + "/actions/runs/" + str(valid[0]["id"]) + "/jobs?per_page=100").get("jobs", [])
    verify_ci_jobs(jobs)
    require(get(prefix + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
            "main advanced; send a new command")

API_ORIGIN = "https://ik5uf7pptx22qo81b0vzfr2e.sin.prisma.build"
RUNTIME_COMPUTE = {"build.sh", "module.mjs", "package.json", "package-lock.json",
                   "prisma.config.ts", "runtime.mjs", "service.mjs"}

def tree_signature(sha, get=api, *, schema=False):
    require(isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{40}", sha), "invalid API source revision")
    data = get("repos/" + REPO + "/git/trees/" + sha + "?recursive=1")
    require(isinstance(data, dict) and data.get("truncated") is False and isinstance(data.get("tree"), list),
            "incomplete source tree")
    def relevant(path):
        if schema:
            return path.startswith("backend/prisma/")
        return path.startswith("backend/") or (
            path.startswith("infra/compute/") and path.split("/", 2)[2] in RUNTIME_COMPUTE)
    items = sorted((x["path"], x["mode"], x["sha"]) for x in data["tree"]
                   if x.get("type") == "blob" and relevant(x["path"]))
    require(bool(items), "missing API source inputs")
    return items

def live_api_revision(origin):
    from smoke import NoRedirect
    require(origin == API_ORIGIN, "incorrect production API origin")
    opener = urllib.request.build_opener(NoRedirect())
    revision = None
    for path, expected in (("/healthz", {"status": "ok", "service": "tando-api"}),
                           ("/readyz", {"status": "ready"})):
        req = urllib.request.Request(origin + path, headers={"Cache-Control": "no-cache"})
        with opener.open(req, timeout=20) as reply:
            require(reply.status == 200 and json.loads(reply.read(4096)) == expected,
                    "production API not ready")
            if path == "/healthz":
                revision = reply.headers.get("X-Tando-Revision")
    require(isinstance(revision, str) and re.fullmatch(r"[0-9a-f]{40}", revision),
            "missing live API revision")
    return revision

def production_receipts(get=api):
    prefix = "repos/" + REPO
    required = {
        ".github/workflows/api-production.yml": {"gate", "deploy", "api-release-proof"},
        ".github/workflows/turso-production.yml": {"gate", "database", "sales-release-proof"},
    }
    page = 1
    while True:
        runs = get(prefix + "/actions/runs?branch=main&per_page=100&page=" + str(page)).get("workflow_runs", [])
        for run in runs:
            path = run.get("path")
            if (path not in required or run.get("head_branch") != "main"
                    or run.get("event") != "issue_comment"):
                continue
            # Keep failed, cancelled and unfinished Turso attempts visible.
            # The run list is newest first; a later actual DB attempt must
            # invalidate an older successful receipt, not be filtered out.
            if path == ".github/workflows/api-production.yml" and (
                    run.get("run_attempt") != 1 or run.get("status") != "completed"
                    or run.get("conclusion") != "success"):
                continue
            yield run, required[path]
        if len(runs) < 100:
            break
        page += 1

def receipt_jobs(run, get=api):
    path = "repos/" + REPO + "/actions/runs/" + str(run["id"]) + "/jobs?per_page=100"
    # Always request all attempts: a rerun may start after the run list
    # was read. Never let a stale run_attempt hide earlier admitted DB work.
    jobs = []
    page = 1
    while True:
        batch = get(path + "&filter=all&page=" + str(page)).get("jobs", [])
        jobs.extend(batch)
        if len(batch) < 100:
            return jobs
        page += 1

def turso_attempt_admitted(jobs):
    # The database job depends on the gate's success. Ordinary issue comments,
    # queued events and rejected gates cannot execute production DB work.
    # Once admitted (or any DB work is observed), missing/failed proof blocks
    # reuse, including an admitted job cancelled before its DB step starts.
    return any(
        (j.get("name") == "gate" and j.get("status") == "completed"
         and j.get("conclusion") == "success")
        or (j.get("name") == "database" and (
            j.get("status") == "in_progress"
            or (j.get("status") == "completed"
                and j.get("conclusion") not in (None, "skipped"))))
        for j in jobs)

def receipt_passed(run, required, get=api, *, jobs=None):
    if jobs is None:
        jobs = receipt_jobs(run, get)
    return (run.get("run_attempt") == 1 and run.get("status") == "completed"
            and run.get("conclusion") == "success"
            and len(jobs) == len(required)
            and {j.get("name") for j in jobs} == required and all(
                j.get("status") == "completed" and j.get("conclusion") == "success"
                and j.get("run_attempt", 1) == 1 for j in jobs))

def verify_compatible_api(sha, get=api, *, origin=None, schema=False):
    """Reuse a proven live deployment only when its runtime inputs are identical."""
    require(get("repos/" + REPO + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
            "main advanced; send a new command")
    live = live_api_revision(origin or os.environ.get("TANDO_API_ORIGIN"))
    require(live == sha or tree_signature(live, get) == tree_signature(sha, get),
            "Backend runtime changed; deploy Backend before this client release")
    schema_signature = tree_signature(sha, get, schema=True) if schema else None
    api_ok = False
    schema_ok = not schema
    for run, required in production_receipts(get):
        revision = run.get("head_sha")
        if not api_ok and run["path"] == ".github/workflows/api-production.yml" and revision == live:
            api_ok = receipt_passed(run, required, get)
        if not schema_ok and run["path"] == ".github/workflows/turso-production.yml":
            jobs = receipt_jobs(run, get)
            # Ignore unadmitted events, including queued ordinary comments.
            # Never fall back past a newer admitted or observed DB attempt.
            if not turso_attempt_admitted(jobs):
                continue
            require(receipt_passed(run, required, get, jobs=jobs)
                    and tree_signature(revision, get, schema=True) == schema_signature,
                    "latest Turso attempt lacks matching successful schema proof; verify schema read-only")
            schema_ok = True
        if api_ok and schema_ok:
            break
    require(api_ok and schema_ok, "live API or matching schema proof missing")
    require(get("repos/" + REPO + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
            "main advanced; send a new command")
    print("Compatible production API:", live)
    return live

def verify_intake_rollout(sha, get=api):
    """Require exact-main deployment and schema receipts before APK publication."""
    verify_main_ci(sha, get)
    prefix = "repos/" + REPO
    # GitHub may omit all step metadata even for completed successful jobs.
    # Dedicated, reviewed proof jobs validate actual upstream step outcomes
    # and exact maintenance mode in the workflow itself. Ordinary successful
    # deploy/database jobs (or skipped proof jobs) are never sufficient.
    requirements = {
        ".github/workflows/api-production.yml": {"gate", "deploy", "api-release-proof"},
        ".github/workflows/turso-production.yml": {"gate", "database", "sales-release-proof"},
    }
    proven = set()
    page = 1
    while len(proven) < len(requirements):
        entries = get(prefix + "/actions/runs?branch=main&per_page=100&page=" + str(page)).get("workflow_runs", [])
        for run in entries:
            path = run.get("path")
            if (path not in requirements or path in proven or run.get("head_sha") != sha
                    or run.get("head_branch") != "main" or run.get("event") != "issue_comment"
                    or run.get("run_attempt") != 1
                    or run.get("status") != "completed" or run.get("conclusion") != "success"):
                continue
            jobs = get(prefix + "/actions/runs/" + str(run["id"]) + "/jobs?per_page=100").get("jobs", [])
            required = requirements[path]
            if (len(jobs) == len(required) and {j.get("name") for j in jobs} == required
                    and all(j.get("status") == "completed" and j.get("conclusion") == "success" for j in jobs)):
                proven.add(path)
        if len(entries) < 100:
            break
        page += 1
    require(proven == set(requirements), "Release requires exact-main production API and successful combined sales migration or read-only schema verification")
    require(get(prefix + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
            "main advanced; send a new command")

def verify_release(sha, actor, actor_id, get=api):
    prefix = "repos/" + REPO
    permission = get(prefix + "/collaborators/" + actor + "/permission")
    user = permission.get("user") or {}
    require(permission.get("permission") in ("write", "admin")
            and user.get("type") == "User" and str(user.get("id")) == actor_id,
            "current repository write/admin permission required")
    require(get(prefix + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
            "main advanced; send a new command")
    verify_main_ci(sha, get)
    prs = get(prefix + "/commits/" + sha + "/pulls")
    candidates = [p for p in prs if p.get("merge_commit_sha") == sha
                  and p.get("merged_at") and p.get("base", {}).get("ref") == "main"]
    require(len(candidates) == 1, "merged PR required")
    pr = get(prefix + "/pulls/" + str(candidates[0]["number"]))
    require(pr.get("merged") is True and pr.get("merge_commit_sha") == sha,
            "merged PR does not match main")
    head = pr.get("head", {}).get("sha")
    require(isinstance(head, str) and re.fullmatch(r"[0-9a-f]{40}", head) is not None,
            "missing PR head")
    # PR review is advisory before merge. Production uses the actual merged
    # PR, authorized actor and exact-main CI, not a bot verdict.
    require(get(prefix + "/git/ref/heads/main").get("object", {}).get("sha") == sha,
            "main advanced; send a new command")

if __name__ == "__main__":
    try:
        with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
            event = json.load(f)
        verify_release(*event_authorization(os.environ, event))
        print("Production command, actor, merged PR and exact main CI verified")
    except Exception as exc:
        print("Production blocked:", str(exc) if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
