"""Select CI work from the actual checked-out diff. Unknown inputs run all."""
import json
import os
import re
import subprocess
from pathlib import Path

KEYS = ("backend", "flutter", "web", "admin", "customer", "release_infra", "policy")
# The checked-out NPP manifest selects the isolated Admin compile identity.
# No CI credentials or deployment authority are inferred from this metadata.
_instance = json.loads((Path(__file__).resolve().parents[2] / "config/instance.json").read_text())
_admin_package = _instance["admin"]["applicationId"]
if not isinstance(_admin_package, str) or not re.fullmatch(r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){2,}", _admin_package) or _admin_package.startswith("vn.tando.") or _admin_package in {"vn.fbmn.order", "vn.fbmn.control"}:
    raise RuntimeError("Invalid Admin package in instance manifest")
ANDROID = {
    "admin": {"flavor": "admin", "target": "lib/main_admin.dart", "package": _admin_package},
    "customer": {"flavor": "customer", "target": "lib/main_customer.dart", "package": "vn.fbmn.order"},
}
WEB_ONLY = {
    "auth_transport_web.dart", "browser_session_factory.dart", "offline_bridge_web.dart",
    "web_capabilities_browser.dart",
}

def classify(paths):
    selected = set()
    for path in paths:
        if path.startswith("docs/") or path in ("README.md", ".gitignore"):
            continue
        if path.startswith("infra/ci/") or path.startswith(".github/workflows/") or path in ("AGENTS.md", ".coderabbit.yaml"):
            selected.add("policy")
            if path == ".github/workflows/customer-web-production.yml":
                selected.add("web")
        elif path.startswith("backend/"):
            selected.add("backend")
        elif path.startswith("infra/compute/production/"):
            selected.update(("backend", "policy"))
        elif path.startswith("infra/compute/"):
            if path.endswith(".py") or path in ("infra/compute/resume-order.mjs", "infra/compute/resume-order.test.mjs"):
                selected.add("policy")
            else:
                selected.add("backend")
        elif path.startswith(("infra/customer-web/", "apps/mobile/web/")):
            selected.update(("web", "policy"))
        elif path.startswith(("infra/apk-release/", "infra/catalog-images/")):
            selected.add("release_infra")
        elif path.startswith("apps/mobile/android_play_source/") or path.startswith("apps/mobile/android_source/app/src/customer/"):
            selected.add("customer")
        elif path.startswith("apps/mobile/android_source/app/src/admin/"):
            selected.add("admin")
        elif path.startswith("apps/mobile/android_source/"):
            selected.update(("admin", "customer"))
        elif path in ("apps/mobile/scripts/check_release_approval.py", "apps/mobile/scripts/test_release_approval.py"):
            selected.add("policy")
        elif path == "apps/mobile/scripts/bootstrap_android.sh":
            selected.update(("admin", "customer", "release_infra"))
        elif path.startswith("apps/mobile/scripts/"):
            selected.add("release_infra")
        elif path == "apps/mobile/lib/main_admin.dart":
            selected.update(("flutter", "admin"))
        elif path == "apps/mobile/lib/main_customer.dart":
            selected.update(("flutter", "web", "customer"))
        elif path.startswith("apps/mobile/lib/core/platform/") and path.rsplit("/", 1)[1] in WEB_ONLY:
            selected.update(("flutter", "web"))
        elif path.startswith("apps/mobile/test/"):
            selected.add("flutter")
            if path.endswith("web_foundation_test.dart"):
                selected.add("web")
        elif path.startswith("apps/mobile/"):
            # Shared Dart, dependencies, assets and unknown mobile inputs may
            # affect every entrypoint; do not guess about cross-imports.
            selected.update(("flutter", "web", "admin", "customer"))
        else:
            return set(KEYS)
    return selected

def diff_paths(base):
    if not isinstance(base, str) or not re.fullmatch(r"[0-9a-f]{40}", base) or base == "0" * 40:
        return None
    try:
        subprocess.run(["git", "merge-base", "--is-ancestor", base, "HEAD"], check=True)
        raw = subprocess.check_output(["git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD"])
        return [p.decode("utf-8") for p in raw.split(b"\0") if p]
    except (OSError, subprocess.CalledProcessError, UnicodeError):
        return None

def changed_paths(env):
    if env.get("GITHUB_EVENT_NAME") == "workflow_dispatch":
        return None
    with open(env["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
        event = json.load(f)
    base = (event.get("pull_request") or {}).get("base", {}).get("sha") if env.get("GITHUB_EVENT_NAME") == "pull_request" else event.get("before")
    return diff_paths(base)

def read_actions(path):
    result = subprocess.run(["gh", "api", path], capture_output=True,
                            check=True, text=True, timeout=10)
    return json.loads(result.stdout)

def last_green_main_revision(repo, get=read_actions):
    # Scope from the most recent tested main tree, not just the prior push.
    # An interrupted/failed run must not silently lose its required tests.
    runs = get("repos/" + repo + "/actions/runs?branch=main&event=push&per_page=100").get("workflow_runs", [])
    for run in runs:
        sha = run.get("head_sha")
        if (run.get("path") == ".github/workflows/ci.yml"
                and run.get("head_branch") == "main"
                and run.get("event") == "push"
                and run.get("status") == "completed"
                and run.get("conclusion") == "success"
                and isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{40}", sha)):
            return sha
    return None

def carry_pending_ci(selected, env, *, get=read_actions, diff=diff_paths):
    if (selected == set(KEYS) or env.get("GITHUB_EVENT_NAME") != "push"
            or env.get("GITHUB_REF") != "refs/heads/main"):
        return selected
    try:
        baseline = last_green_main_revision(env["GITHUB_REPOSITORY"], get)
        paths = diff(baseline) if baseline else None
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError):
        paths = None
    # Retain the immediate push scope and add only inherited changes. With
    # no reliable ancestral green baseline we must validate the whole tree.
    return set(KEYS) if paths is None else selected | classify(paths)

def last_proven_web_revision(repo, get=read_actions):
    # Bounded read-only lookup; missing/ambiguous proof selects web CI,
    # never authorizes a deployment or causes unrelated Android builds.
    prefix = "repos/" + repo
    runs = get(prefix + "/actions/workflows/customer-web-production.yml/runs?branch=main&per_page=20").get("workflow_runs", [])
    for run in runs:
        if (run.get("path") != ".github/workflows/customer-web-production.yml"
                or run.get("head_branch") != "main"
                or run.get("event") not in ("workflow_run", "issue_comment")):
            continue
        sha = run.get("head_sha")
        if (run.get("run_attempt") != 1 or run.get("status") != "completed"
                or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha)
                or type(run.get("id")) is not int):
            return None
        jobs = get(prefix + "/actions/runs/" + str(run["id"]) + "/jobs?per_page=100&filter=all").get("jobs", [])
        if (len(jobs) != 2 or {j.get("name") for j in jobs} != {"publish", "publication-proof"}
                or not all(j.get("status") == "completed" and j.get("run_attempt", 1) == 1 for j in jobs)):
            return None
        by_name = {j["name"]: j for j in jobs}
        publish = by_name["publish"]
        proof = by_name["publication-proof"]
        if run.get("conclusion") == "success" and all(j.get("conclusion") == "success" for j in jobs):
            return sha
        # Only skip a run that demonstrably did not upload. A failed/cancelled
        # smoke may leave its build live, so an older success is not a baseline.
        if proof.get("conclusion") == "skipped" and (
                publish.get("conclusion") == "skipped" or (
                    publish.get("conclusion") == "success" and
                    any(step.get("name") == "Upload versioned package with Pages Functions (production only)"
                        and step.get("status") == "completed" and step.get("conclusion") == "skipped"
                        for step in (publish.get("steps") or [])))):
            continue
        return None
    return None

def carry_pending_web(selected, env, *, get=read_actions, diff=diff_paths):
    if ("web" in selected or env.get("GITHUB_EVENT_NAME") != "push"
            or env.get("GITHUB_REF") != "refs/heads/main"):
        return selected
    try:
        revision = last_proven_web_revision(env["GITHUB_REPOSITORY"], get)
        paths = diff(revision) if revision else None
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError):
        paths = None
    if paths is None or "web" in classify(paths):
        print("Customer PWA production proof missing or older than web inputs; carry web CI forward")
        return selected | {"web"}
    return selected

def outputs(selected):
    result = {key: str(key in selected).lower() for key in KEYS}
    result["android"] = str(bool(selected & ANDROID.keys())).lower()
    result["matrix"] = json.dumps({"include": [ANDROID[key] for key in ANDROID if key in selected]}, separators=(",", ":"))
    return result

if __name__ == "__main__":
    paths = changed_paths(os.environ)
    selected = set(KEYS) if paths is None else classify(paths)
    selected = carry_pending_ci(selected, os.environ)
    # No production PWA receipt exists while the instance is disabled.
    # Keep exact green-main carry-forward; do not rebuild web on unrelated LOTs.
    if _instance["productionEnabled"]:
        selected = carry_pending_web(selected, os.environ)
    values = outputs(selected)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        for key, value in values.items():
            f.write(key + "=" + value + "\n")
    print("Required CI scope:", ", ".join(sorted(selected)) or "documentation only")
