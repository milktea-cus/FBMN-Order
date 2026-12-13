#!/usr/bin/env python3
"""Authorize the locked first production API deployment against independently stored policy.
Never copy target policy into the environment from CI. Never print policy values.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ENVIRONMENT = "fbmn-instance-production"
TARGETS = {
    "milktea-cus/FBMN-Control": {
        "id": 1489891113, "instance": "fbmn-control", "project": "efbzvt9xba8c7om7od49smet",
        "service": "cps_rzkrr02qigc09kqiezhjf5lz",
        "url": "libsql://fbmn-control-milktea.aws-ap-southeast-1.turso.io",
    },
    "milktea-cus/FBMN-Order": {
        "id": 1487165614, "instance": "fbmn-order", "project": "ljz0slruw02mndemnp92loz2",
        "service": "cps_mzp3zeom4lzm4lze5j4c71y3",
        "url": "libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io",
    },
}
OWNER = 301684921

def require(ok, code):
    if not ok:
        raise ValueError(code)

def strict_json(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, "duplicate_policy_key")
            result[key] = value
        return result
    require(isinstance(raw, str) and 0 < len(raw) <= 48000, "invalid_policy_size")
    return json.loads(raw, object_pairs_hook=unique)

class PolicyDiagnostic(ValueError):
    """Only fixed labels, trusted expected field names, and numeric status."""


def api_label(path):
    if path.endswith("/variables/FBMN_RELEASE_POLICY"):
        return "environment_variable"
    if "/deployment-branch-policies?" in path:
        return "environment_branch_rules"
    if path.endswith("/environments/" + ENVIRONMENT):
        return "environment"
    if path.endswith("/permission"):
        return "owner_permission"
    if "/actions/runs" in path:
        return "ci_readback"
    if "/commits/" in path or "/pulls/" in path:
        return "reviewed_pr"
    if "/branches/" in path or "/git/ref/" in path:
        return "main_ref"
    if "/issues/" in path:
        return "release_issue"
    return "repository"


def github(path):
    child = dict(os.environ)
    token = child.pop("FBMN_POLICY_READ_TOKEN", "")
    expected = "repos/" + os.environ["GITHUB_REPOSITORY"] + "/environments/" + ENVIRONMENT + "/variables/FBMN_RELEASE_POLICY"
    if path == expected:
        if not token:
            raise PolicyDiagnostic("environment_variable: policy_read_credential_missing")
        child["GH_TOKEN"] = token
    label = api_label(path)
    try:
        result = subprocess.run(["gh", "api", "--hostname", "github.com", "--method", "GET", path],
                                env=child, capture_output=True, text=True, check=True, timeout=30)
    except subprocess.CalledProcessError as error:
        # gh's stderr may contain provider data. Extract only the HTTP status.
        status = re.search(r"\(HTTP ([1-5][0-9]{2})\)", error.stderr or "")
        raise PolicyDiagnostic(label + ": HTTP " + (status[1] if status else "unknown")) from None
    except subprocess.TimeoutExpired:
        raise PolicyDiagnostic(label + ": timeout") from None
    except OSError:
        raise PolicyDiagnostic(label + ": cli_unavailable") from None
    try:
        value = json.loads(result.stdout)
    except ValueError:
        raise PolicyDiagnostic(label + ": invalid_api_json") from None
    print("FBMN policy read: " + label + " OK", flush=True)
    return value


def mismatch_fields(expected, actual, prefix):
    """Return only names from the reviewed expected schema, never input values."""
    if not isinstance(expected, dict) or not isinstance(actual, dict):
        return [prefix]
    differences = []
    if set(actual) - set(expected):
        differences.append(prefix + " (extra keys)")
    for key, value in expected.items():
        name = prefix + "." + key
        if key not in actual:
            differences.append(name + " (missing)")
        elif actual[key] != value or type(actual[key]) is not type(value):
            differences.extend(mismatch_fields(value, actual[key], name))
    return differences


def require_match(expected, actual, prefix):
    if actual != expected:
        fields = mismatch_fields(expected, actual, prefix)
        raise PolicyDiagnostic("mismatch: " + ", ".join(fields[:12]))


# Order reuses the existing release verifier; translate only its known
# constant errors. Unexpected exception text may contain input and is hidden.
SAFE_ERRORS = {
    "untrusted_context", "locked_manifest_mismatch", "protected_environment_mismatch",
    "protected_main_policy_mismatch", "protected_policy_missing", "protected_policy_mismatch",
    "protected_target_mismatch", "protected_provider_inventory_mismatch",
    "actual_repository_mismatch", "release_actor_mismatch", "main_advanced",
    "duplicate_policy_key", "invalid_policy_size",
    "main-only protected environment", "exact main deployment branch policy",
    "environment-scoped release policy", "protected environment identity",
    "duplicate protected policy key", "protected policy size",
    "protected release policy", "actor login", "actual repository identity",
    "current authorized human release actor access", "current release issue",
    "main advanced", "main advanced during preflight", "exact merged PR required",
    "merged PR identity", "CI revision", "exact repository CI not green",
    "incomplete CI jobs", "CI job identity", "CI job failure", "CI scope/aggregate failed",
    "ambiguous Android aggregate", "ambiguous Admin CI jobs", "Admin CI package",
    "Exact reviewed CI run not found",
}


def safe_error(error):
    if isinstance(error, PolicyDiagnostic):
        return str(error)
    if isinstance(error, json.JSONDecodeError):
        return "invalid_json"
    if isinstance(error, ValueError):
        message = str(error)
        # Order's manifest.require prefixes its constant validation labels.
        # Strip only that exact prefix, then apply the same fixed allowlist.
        prefix = "Invalid or untrusted instance field: "
        if message.startswith(prefix):
            message = message[len(prefix):]
        if message in SAFE_ERRORS:
            return message
    return "invalid_response_or_policy_shape"

def policy_target(repo_name, spec, root):
    repository = {"fullName": repo_name, "id": spec["id"], "ownerId": OWNER,
                  "ownerType": "User", "releaseActorId": OWNER}
    backend = {"prismaProjectId": spec["project"], "prismaServiceId": spec["service"],
               "apiOrigin": None, "tursoUrl": spec["url"]}
    if spec["instance"] == "fbmn-order":
        # Reuse the existing manifest validator. Its general release preflight
        # still requires a complete productionEnabled=true policy.
        sys.path.insert(0, str(root / "infra/instance"))
        from manifest import load_json, validate_instance
        instance = validate_instance(load_json(root / "config/instance.json"))
        require(instance["instanceId"] == spec["instance"] and instance["productionEnabled"] is False
                and instance["repository"] == {**repository, "issue": 2}
                and all(instance["backend"].get(k) == v for k, v in backend.items()),
                "locked_manifest_mismatch")
        return instance
    return {"instanceId": spec["instance"], "productionEnabled": False,
            "repository": repository, "backend": backend}

def expected_inventory(spec):
    return {"prisma": {"projectId": spec["project"], "serviceId": spec["service"], "origin": None},
            "turso": {"url": spec["url"]}}

def verify(env, event, root, get=github):
    repo_name = env.get("GITHUB_REPOSITORY")
    spec = TARGETS.get(repo_name)
    sha = env.get("GITHUB_SHA", "")
    require(spec is not None and env.get("GITHUB_REPOSITORY_ID") == str(spec["id"])
            and env.get("GITHUB_REPOSITORY_OWNER_ID") == str(OWNER)
            and env.get("GITHUB_ACTOR_ID") == str(OWNER)
            and env.get("GITHUB_REF") == "refs/heads/main"
            and not env.get("GITHUB_HEAD_REF") and env.get("GITHUB_RUN_ATTEMPT") == "1"
            and env.get("GITHUB_EVENT_NAME") == "issue_comment"
            and re.fullmatch("[a-f0-9]{40}", sha), "untrusted_context")
    issue, comment, repository = (event.get(k) or {} for k in ("issue", "comment", "repository"))
    require(event.get("action") == "created" and repository.get("id") == spec["id"]
            and repository.get("full_name") == repo_name and repository.get("default_branch") == "main"
            and isinstance(issue.get("number"), int) and issue["number"] > 0
            and (spec["instance"] != "fbmn-order" or
                 (issue["number"] == 2 and issue.get("state") == "open" and "pull_request" not in issue))
            , "untrusted_context")
    body = comment.get("body")
    reconcile = re.fullmatch(r"/turso reconcile " + sha + r" ([A-Za-z0-9][A-Za-z0-9_-]{0,99})", body or "")
    require(body == "/deploy fbmn api " + sha or body == "/turso bootstrap " + sha or reconcile is not None, "untrusted_context")
    actor = env.get("GITHUB_ACTOR", "")
    require(re.fullmatch("[A-Za-z0-9][A-Za-z0-9-]{0,38}", actor)
            and all(u.get("id") == OWNER and u.get("type") == "User" and u.get("login") == actor
                    for u in (event.get("sender") or {}, comment.get("user") or {})), "untrusted_context")
    prefix = "repos/" + repo_name
    target = policy_target(repo_name, spec, root)
    if spec["instance"] == "fbmn-order":
        from release_policy import verify_environment, verify_reviewed_main
        trusted = verify_environment(prefix, ENVIRONMENT, get)
    else:
        path = prefix + "/environments/" + ENVIRONMENT
        protected = get(path)
        branch = protected.get("deployment_branch_policy") or {}
        require(protected.get("name") == ENVIRONMENT and type(protected.get("id")) is int
                and protected["id"] > 0 and branch.get("custom_branch_policies") is True
                and branch.get("protected_branches") is False, "protected_environment_mismatch")
        policies = get(path + "/deployment-branch-policies?per_page=100")
        entries = policies.get("branch_policies", [])
        require(policies.get("total_count") == 1 and len(entries) == 1
                and entries[0].get("name") == "main" and entries[0].get("type", "branch") == "branch",
                "protected_main_policy_mismatch")
        variable = get(path + "/variables/FBMN_RELEASE_POLICY")
        require(variable.get("name") == "FBMN_RELEASE_POLICY", "protected_policy_missing")
        trusted = strict_json(variable.get("value"))
        require(isinstance(trusted, dict)
                and set(trusted) == {"schemaVersion", "environmentId", "target", "inventory"}
                and type(trusted["schemaVersion"]) is int and trusted["schemaVersion"] == 1
                and type(trusted["environmentId"]) is int and trusted["environmentId"] == protected["id"],
                "protected_policy_mismatch")
    require_match(target, trusted.get("target"), "target")
    require(trusted["target"]["productionEnabled"] is False, "protected_target_mismatch")
    observed = trusted.get("inventory")
    required = expected_inventory(spec)
    require(isinstance(observed, dict), "protected_provider_inventory_mismatch")
    for key, expected in required.items():
        require_match(expected, observed.get(key), "inventory." + key)
    if spec["instance"] == "fbmn-order":
        # Full release policy fields may exist, but no unrelated origin, signing
        # or release flag can authorize this narrow first-schema command.
        verify_reviewed_main(target["repository"], env, target["admin"]["applicationId"], get)
    else:
        actual = get(prefix)
        require(actual.get("id") == spec["id"] and actual.get("full_name") == repo_name
                and actual.get("default_branch") == "main"
                and actual.get("owner", {}).get("id") == OWNER
                and actual.get("owner", {}).get("type") == "User", "actual_repository_mismatch")
        permission = get(prefix + "/collaborators/" + actor + "/permission")
        require(permission.get("permission") == "admin" and permission.get("user", {}).get("id") == OWNER,
                "release_actor_mismatch")
        require(get(prefix + "/branches/main").get("commit", {}).get("sha") == sha, "main_advanced")
    return {"instance": spec["instance"], "sourceSha": sha, "operation": "reconcile" if reconcile else ("deploy-api" if body == "/deploy fbmn api " + sha else "first-schema"),
            "versionId": reconcile[1] if reconcile else None,
            "serviceId": spec["service"], "productionAuthorized": False}

def main():
    try:
        root = Path(os.environ["GITHUB_WORKSPACE"])
        result = verify(os.environ, json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()), root)
        # Non-secret proof; the SDK verifies this exact operation again before OIDC.
        Path(os.environ["RUNNER_TEMP"], "fbmn-first-schema-policy.json").write_text(json.dumps(result))
        print("FBMN protected first-schema policy verified; business release remains locked")
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        raise SystemExit("FBMN first-schema denied: " + safe_error(error)) from None

if __name__ == "__main__":
    main()
