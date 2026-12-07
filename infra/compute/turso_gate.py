#!/usr/bin/env python3
"""First-schema operation, separately authorized by the repository owner."""
import json
import os
import sys

import gate

OWNER = "doduytan750-arch"
OWNER_ID = "362975011"

def authorize(env, event):
    gate.require(env.get("GITHUB_ACTOR") == OWNER and env.get("GITHUB_ACTOR_ID") == OWNER_ID,
                 "only the repository owner may authorize Turso maintenance")
    sha = env.get("GITHUB_SHA", "")
    body = (event.get("comment") or {}).get("body")
    if body == "/turso inspect " + sha:
        mode = "inspect"
        args = gate.event_authorization(env, event, command="/turso inspect", require_sha=True)
    elif body == "/turso audit-catalog " + sha:
        mode = "audit-catalog"
        args = gate.event_authorization(env, event, command="/turso audit-catalog", require_sha=True)
    elif body == "/turso regroup-packaging " + sha + " provider-recovery":
        mode = "regroup-packaging"
        args = gate.event_authorization(env, event, command="/turso regroup-packaging", require_sha=True, suffix=" provider-recovery")
    elif body == "/turso check-catalog " + sha:
        mode = "check-catalog"
        args = gate.event_authorization(env, event, command="/turso check-catalog", require_sha=True)
    elif body == "/turso seed-catalog " + sha + " backup-confirmed":
        mode = "seed-catalog"
        args = gate.event_authorization(env, event, command="/turso seed-catalog",
                                        require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso migrate-price-access " + sha + " backup-confirmed":
        mode = "migrate-price-access"
        args = gate.event_authorization(env, event, command="/turso migrate-price-access", require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso verify-price-access " + sha:
        mode = "verify-price-access"
        args = gate.event_authorization(env, event, command="/turso verify-price-access", require_sha=True)
    elif body == "/turso migrate-packs " + sha + " backup-confirmed":
        mode = "migrate-packs"
        args = gate.event_authorization(env, event, command="/turso migrate-packs", require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso verify-packs " + sha:
        mode = "verify-packs"
        args = gate.event_authorization(env, event, command="/turso verify-packs", require_sha=True)
    elif body == "/turso migrate-home " + sha + " backup-confirmed":
        mode = "migrate-home"
        args = gate.event_authorization(env, event, command="/turso migrate-home", require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso verify-home " + sha:
        mode = "verify-home"
        args = gate.event_authorization(env, event, command="/turso verify-home", require_sha=True)
    elif body == "/turso migrate-sales-polish " + sha + " backup-confirmed":
        mode = "migrate-sales-polish"
        args = gate.event_authorization(env, event, command="/turso migrate-sales-polish", require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso verify-sales-polish " + sha:
        mode = "verify-sales-polish"
        args = gate.event_authorization(env, event, command="/turso verify-sales-polish", require_sha=True)
    elif body == "/turso migrate-contact " + sha + " backup-confirmed":
        mode = "migrate-contact"
        args = gate.event_authorization(env, event, command="/turso migrate-contact", require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso verify-contact " + sha:
        mode = "verify-contact"
        args = gate.event_authorization(env, event, command="/turso verify-contact", require_sha=True)
    elif body == "/turso verify-intake " + sha:
        mode = "verify-intake"
        args = gate.event_authorization(env, event, command="/turso verify-intake", require_sha=True)
    elif body == "/turso initialize-empty " + sha:
        mode = "initialize-empty"
        args = gate.event_authorization(env, event, command="/turso initialize-empty", require_sha=True)
    elif body == "/turso initialize " + sha + " backup-confirmed":
        mode = "initialize"
        args = gate.event_authorization(env, event, command="/turso initialize",
                                        require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso migrate-catalog " + sha + " backup-confirmed":
        mode = "migrate-catalog"
        args = gate.event_authorization(env, event, command="/turso migrate-catalog",
                                        require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso migrate-intake " + sha + " backup-confirmed":
        mode = "migrate-intake"
        args = gate.event_authorization(env, event, command="/turso migrate-intake", require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso migrate-ordering " + sha + " backup-confirmed":
        mode = "migrate-ordering"
        args = gate.event_authorization(env, event, command="/turso migrate-ordering",
                                        require_sha=True, suffix=" backup-confirmed")
    elif body == "/turso migrate-ordering " + sha + " verify-empty-recovery":
        # This is not a waiver: the runner must verify an empty business-data
        # baseline and rehearse a complete transactional rollback before writing.
        mode = "migrate-ordering-empty-recovery"
        args = gate.event_authorization(env, event, command="/turso migrate-ordering",
                                        require_sha=True, suffix=" verify-empty-recovery")
    elif body == "/turso migrate-ordering " + sha + " provider-recovery":
        # Creates and verifies a fresh, private Turso recovery branch before any DDL.
        mode = "migrate-ordering-provider-recovery"
        args = gate.event_authorization(env, event, command="/turso migrate-ordering",
                                        require_sha=True, suffix=" provider-recovery")
    else:
        raise RuntimeError("exact Turso command and current main SHA required")
    return mode, args

if __name__ == "__main__":
    try:
        with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as f:
            event = json.load(f)
        mode, args = authorize(os.environ, event)
        gate.verify_release(*args)
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write("mode=" + mode + "\n")
        if mode == "migrate-ordering-empty-recovery":
            print("Empty business-data recovery baseline and rollback must be verified by the database runner.")
        print("Owner, merged PR and exact main CI verified for Turso " + mode)
    except Exception as exc:
        print("Turso maintenance blocked:", str(exc) if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
