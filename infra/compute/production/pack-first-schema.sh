#!/usr/bin/env bash
set -euo pipefail
test -s "$RUNNER_TEMP/fbmn-production-api/index.js"
test -s "$RUNNER_TEMP/fbmn-first-schema-plan.json"
test -s "$RUNNER_TEMP/fbmn-prisma-cli/package-lock.json"
tar -C "$RUNNER_TEMP" -czf "$RUNNER_TEMP/fbmn-production-api.tar.gz" \
  fbmn-production-api fbmn-first-schema-plan.json fbmn-prisma-cli
