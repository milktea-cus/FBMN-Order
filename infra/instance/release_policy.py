#!/usr/bin/env python3
"""Read-only protected release preflight. No provider mutation or provider credentials.

Only GitHub's environment-scoped variable API can supply trusted policy.
A matching policy is necessary, not a live provider verification or release
receipt. LOT 05 must wire actual provider identity/credential readback, backup,
and rechecks into the mutation jobs before enabling them.
"""
import argparse
import json
import os
import re
import subprocess
from urllib.parse import quote
from manifest import (ROOT, PACKAGE, LEGACY, keys, require, load_json, validate_instance,
                      validate_platform, authorize_instance_issue,
                      authorize_customer_repository)

INSTANCE_ENV = "fbmn-instance-production"
CUSTOMER_ENV = "fbmn-customer-play-production"
COMMANDS = {"api": "/deploy production", "web": "/deploy web production",
            "admin": "/apk publish admin", "database": "/turso inspect"}
SHA = re.compile(r"[a-f0-9]{40}")
WORKFLOW = ".github/workflows/ci.yml"


def api(path):
    # The built-in job token lacks Environments:read. Use the dedicated,
    # repository-scoped read token only for this exact environment-variable GET.
    # Remove it from every other child process environment; never print stderr.
    child = dict(os.environ)
    policy_token = child.pop("FBMN_POLICY_READ_TOKEN", "")
    if re.fullmatch(r"repos/[A-Za-z0-9-]+/[A-Za-z0-9_.-]+/environments/"
                    r"fbmn-(?:instance|customer-play)-production/variables/FBMN_RELEASE_POLICY", path):
        require(bool(policy_token), "environment policy read credential missing")
        child["GH_TOKEN"] = policy_token
    result = subprocess.run(["gh", "api", "--hostname", "github.com", "--method", "GET", path],
                            env=child, capture_output=True, check=True, text=True, timeout=30)
    return json.loads(result.stdout)


def strict_json(raw):
    def unique(pairs):
        d = {}
        for key, value in pairs:
            require(key not in d, "duplicate protected policy key")
            d[key] = value
        return d
    require(isinstance(raw, str) and 0 < len(raw) <= 48000, "protected policy size")
    return json.loads(raw, object_pairs_hook=unique)


def inventory(instance):
    """Exact non-secret resource identities to compare with independent provider
    readback. A matching URL alone does not prove the credential's scope."""
    b, c, a = (instance[k] for k in ("backend", "cloudflare", "admin"))
    return {
        "prisma": {"projectId": b["prismaProjectId"], "serviceId": b["prismaServiceId"],
                   "origin": b["apiOrigin"]},
        "turso": {"url": b["tursoUrl"]},
        "neon": {"authUrl": b["neonAuthUrl"]},
        "pages": {"accountId": c["accountId"], "project": c["pagesProject"], "origin": c["pagesOrigin"]},
        "images": {"accountId": c["accountId"], "worker": c["imageWorker"],
                   "bucket": c["imageBucket"], "origin": c["imageOrigin"], "publicBucket": False},
        "adminRelease": {"accountId": c["accountId"], "worker": c["releaseWorker"],
                         "bucket": c["releaseBucket"], "origin": c["releaseOrigin"], "publicBucket": False,
                         "applicationId": a["applicationId"], "signerSha256": a["signerSha256"]},
        "adminFirebase": {"projectId": a["firebaseProjectId"], "appId": a["firebaseAppId"],
                          "applicationId": a["applicationId"]},
    }


def admin_worker_policy(instance):
    b, c, a, r = (instance[k] for k in ("backend", "cloudflare", "admin", "repository"))
    return {"schemaVersion": 1, "productionEnabled": instance["productionEnabled"],
            "instanceId": instance["instanceId"],
            "repository": {k: r[k] for k in ("fullName", "id", "ownerId", "ownerType", "releaseActorId")},
            "environment": INSTANCE_ENV, "applicationId": a["applicationId"],
            "signerSha256": a["signerSha256"], "accountId": c["accountId"],
            "bucket": c["releaseBucket"], "worker": c["releaseWorker"], "origin": c["releaseOrigin"]}


def customer_inventory(platform):
    c = platform["customer"]
    return {"play": {"applicationId": c["applicationId"], "distribution": c["distribution"],
                     "appSignerSha256": c["signerSha256"], "uploadSignerSha256": c["uploadSignerSha256"]},
            "customerFirebase": {"projectId": c["firebaseProjectId"], "appId": c["firebaseAppId"],
                                 "applicationId": c["applicationId"]},
            "routing": {"resolverOrigin": c["resolverOrigin"], "relayOrigin": c["relayOrigin"]}}


def verify_observed_targets(expected, observed):
    """Compare resource identity readback, never credentials. Callers must obtain
    observed from the actual provider/credential, not copy the expected object."""
    require(isinstance(observed, dict) and set(expected) == set(observed), "provider inventory shape")
    for service, wanted in expected.items():
        require(type(observed[service]) is dict and observed[service] == wanted,
                "provider binding mismatch: " + service)


def verify_environment(prefix, name, get):
    path = prefix + "/environments/" + name
    env = get(path)
    policy = env.get("deployment_branch_policy") or {}
    require(env.get("name") == name and type(env.get("id")) is int and env["id"] > 0
            and policy.get("custom_branch_policies") is True
            and policy.get("protected_branches") is False, "main-only protected environment")
    branches = get(path + "/deployment-branch-policies?per_page=100")
    entries = branches.get("branch_policies", [])
    require(branches.get("total_count") == 1 and len(entries) == 1
            and entries[0].get("name") == "main" and entries[0].get("type", "branch") == "branch",
            "exact main deployment branch policy")
    # Do not use vars.* / secrets.* fallback: a repo variable of the same name
    # must not silently substitute for missing protected environment policy.
    variable = get(path + "/variables/FBMN_RELEASE_POLICY")
    require(variable.get("name") == "FBMN_RELEASE_POLICY", "environment-scoped release policy")
    trusted = strict_json(variable.get("value"))
    keys(trusted, {"schemaVersion", "environmentId", "target", "inventory"}, "protected release policy")
    require(type(trusted["schemaVersion"]) is int and trusted["schemaVersion"] == 1
            and type(trusted["environmentId"]) is int and trusted["environmentId"] == env["id"],
            "protected environment identity")
    return trusted


def verify_ci_jobs(jobs, admin_package):
    base = {"scope", "ci-result", "release-policy", "backend", "flutter",
            "customer-web", "release-infra"}
    names = {j.get("name") for j in jobs}
    android = {"android (customer, lib/main_customer.dart, vn.fbmn.order)"}
    if admin_package is not None:
        android.add("android (admin, lib/main_admin.dart, " + admin_package + ")")
    else:
        # Customer proof does not load or validate a distributor's Admin
        # manifest. Allow at most one syntactically valid Admin matrix job
        # alongside Customer; aggregate CI still validates the selected scope.
        admin_jobs = []
        for name in names:
            match = re.fullmatch(r"android \(admin, lib/main_admin\.dart, (" + PACKAGE + r")\)",
                                 name) if isinstance(name, str) else None
            if match:
                package = match[1]
                require(package not in ("vn.fbmn.order", "vn.fbmn.control")
                        and not any(old in package.lower() for old in LEGACY), "Admin CI package")
                admin_jobs.append(name)
        require(len(admin_jobs) <= 1, "ambiguous Admin CI jobs")
        android.update(admin_jobs)
    # Existing CI's scope/aggregate checks enforce exactly the selected jobs.
    # GitHub represents an entirely skipped matrix by the single name android.
    require(len(names) == len(jobs) and base <= names
            and (names - base == {"android"} or
                 bool(names - base) and names - base <= android), "CI job identity")
    require(all(j.get("status") == "completed" and j.get("conclusion") in ("success", "skipped")
                for j in jobs), "CI job failure")
    require(all(j["conclusion"] == "success" for j in jobs if j["name"] in {"scope", "ci-result"}),
            "CI scope/aggregate failed")
    require(all(j["conclusion"] == "skipped" for j in jobs if j["name"] == "android"),
            "ambiguous Android aggregate")


def verify_ci(prefix, repo_id, sha, event, branch, admin_package, get):
    require(isinstance(sha, str) and SHA.fullmatch(sha) is not None, "CI revision")
    query = (prefix + "/actions/runs?branch=" + quote(branch, safe="") +
             "&per_page=100&page=")
    for page in range(1, 21):
        entries = get(query + str(page)).get("workflow_runs", [])
        matching = [run for run in entries if run.get("path") == WORKFLOW
                    and run.get("head_sha") == sha and run.get("event") == event
                    and run.get("head_branch") == branch]
        if matching:
            # Most recent exact run, even if failed or incomplete: never hide a
            # newer failure behind an older successful run.
            run = matching[0]
            require(run.get("status") == "completed" and run.get("conclusion") == "success"
                    and (run.get("repository") or {}).get("id") == repo_id
                    and (run.get("head_repository") or {}).get("id") == repo_id
                    and type(run.get("id")) is int and type(run.get("run_attempt")) is int,
                    "exact repository CI not green")
            result = get(prefix + "/actions/runs/" + str(run["id"]) +
                         "/attempts/" + str(run["run_attempt"]) + "/jobs?per_page=100")
            jobs = result.get("jobs", [])
            require(result.get("total_count") == len(jobs), "incomplete CI jobs")
            verify_ci_jobs(jobs, admin_package)
            return run["id"]
        if len(entries) < 100:
            break
    raise ValueError("Exact reviewed CI run not found")


def verify_reviewed_main(repo, env, admin_package, get):
    prefix = "repos/" + repo["fullName"]
    sha, actor = env["GITHUB_SHA"], env.get("GITHUB_ACTOR", "")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}", actor) is not None, "actor login")
    actual = get(prefix)
    require(actual.get("id") == repo["id"] and actual.get("full_name") == repo["fullName"]
            and (actual.get("owner") or {}).get("id") == repo["ownerId"]
            and (actual.get("owner") or {}).get("type") == repo["ownerType"]
            and actual.get("default_branch") == "main", "actual repository identity")
    permission = get(prefix + "/collaborators/" + actor + "/permission")
    user = permission.get("user") or {}
    require(user.get("id") == repo["releaseActorId"] and user.get("login") == actor
            and user.get("type") == "User" and permission.get("permission") == "admin",
            "current authorized human release actor access")
    if "issue" in repo:
        issue = get(prefix + "/issues/" + str(repo["issue"]))
        require(issue.get("number") == repo["issue"] and issue.get("state") == "open"
                and "pull_request" not in issue, "current release issue")
    ref = prefix + "/git/ref/heads/main"
    require(get(ref).get("object", {}).get("sha") == sha, "main advanced")
    main_run = verify_ci(prefix, repo["id"], sha, "push", "main", admin_package, get)
    prs = get(prefix + "/commits/" + sha + "/pulls?per_page=100")
    candidates = [p for p in prs if p.get("merge_commit_sha") == sha and p.get("merged_at")
                  and p.get("base", {}).get("ref") == "main"]
    require(len(candidates) == 1, "exact merged PR required")
    pr = get(prefix + "/pulls/" + str(candidates[0]["number"]))
    head, base = pr.get("head") or {}, pr.get("base") or {}
    require(pr.get("merged") is True and pr.get("merge_commit_sha") == sha
            and base.get("ref") == "main" and (base.get("repo") or {}).get("id") == repo["id"]
            and (head.get("repo") or {}).get("id") == repo["id"]
            and isinstance(head.get("ref"), str) and bool(head["ref"]), "merged PR identity")
    pr_run = verify_ci(prefix, repo["id"], head.get("sha"), "pull_request", head["ref"], admin_package, get)
    require(get(ref).get("object", {}).get("sha") == sha, "main advanced during preflight")
    return {"mainCiRun": main_run, "prCiRun": pr_run, "pullRequest": pr["number"]}


def preflight(kind, instance, platform, env, event, get=api):
    validate_platform(platform)
    if kind == "customer":
        repo = platform["customer"]["releaseRepository"]
        require(platform["customer"]["playReleaseEnabled"], "Customer Play release disabled")
        require(env.get("GITHUB_REPOSITORY") == repo["fullName"]
                and env.get("GITHUB_REPOSITORY_ID") == str(repo["id"]), "canonical Customer repository")
        name = CUSTOMER_ENV
    else:
        validate_instance(instance)
        require(kind in COMMANDS and instance["productionEnabled"], "instance production disabled")
        repo = instance["repository"]
        require(env.get("GITHUB_REPOSITORY") == repo["fullName"]
                and env.get("GITHUB_REPOSITORY_ID") == str(repo["id"]), "instance repository")
        name = INSTANCE_ENV
    # Reject unauthorized initiators before accessing the protected variable.
    require(env.get("GITHUB_ACTOR_ID") == str(repo["releaseActorId"])
            and env.get("GITHUB_REPOSITORY_OWNER_ID") == str(repo["ownerId"])
            and env.get("GITHUB_REF") == "refs/heads/main"
            and not env.get("GITHUB_HEAD_REF") and env.get("GITHUB_RUN_ATTEMPT") == "1",
            "authorized fresh main context")
    trusted = verify_environment("repos/" + repo["fullName"], name, get)
    if kind == "customer":
        authorize_customer_repository(platform, trusted["target"], env)
        require(event.get("inputs", {}).get("confirm") == "PUBLISH-CUSTOMER " + env["GITHUB_SHA"],
                "exact Customer Play confirmation")
        expected = customer_inventory(platform)
        # The shared Play pipeline has no instance DB, R2 or admin signing configuration.
        plan = {"distribution": "google-play", "applicationId": platform["customer"]["applicationId"],
                "firebaseProjectId": platform["customer"]["firebaseProjectId"],
                "firebaseAppId": platform["customer"]["firebaseAppId"],
                "resolverOrigin": platform["customer"]["resolverOrigin"],
                "appSignerSha256": platform["customer"]["signerSha256"],
                "uploadSignerSha256": platform["customer"]["uploadSignerSha256"]}
    else:
        authorize_instance_issue(instance, trusted["target"], env, event, COMMANDS[kind])
        expected = inventory(instance)
        plan = {"instanceId": instance["instanceId"], "kind": kind,
                "resources": {k: expected[k] for k in
                    {"api": ("prisma", "turso", "neon", "images", "adminFirebase"),
                     "database": ("turso",), "web": ("pages", "prisma", "images"),
                     "admin": ("adminRelease", "adminFirebase", "prisma", "images")}[kind]}}
    if kind == "admin":
        plan["oidcPolicy"] = admin_worker_policy(instance)
    verify_observed_targets(expected, trusted["inventory"])
    proof = verify_reviewed_main(repo, env, None if kind == "customer" else instance["admin"]["applicationId"], get)
    return {"revision": env["GITHUB_SHA"], "policy": name, "plan": plan, **proof,
            "productionAuthorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=(*COMMANDS, "customer"))
    args = parser.parse_args()
    try:
        result = preflight(args.kind, None if args.kind == "customer" else load_json(ROOT / "config/instance.json"),
                           load_json(ROOT / "config/platform.json"), os.environ,
                           load_json(os.environ["GITHUB_EVENT_PATH"]))
        print(json.dumps(result, sort_keys=True))
        print("Protected policy preflight passed. No provider verification, deploy, signing or release authorized.")
    except (ValueError, RuntimeError, OSError, KeyError, TypeError, subprocess.SubprocessError):
        # Neither raw policy, subprocess stderr nor exception values may leak.
        raise SystemExit("FBMN preflight denied: missing or mismatched protected policy, identity or CI.") from None


if __name__ == "__main__":
    main()
