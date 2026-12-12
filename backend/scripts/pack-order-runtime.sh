#!/usr/bin/env bash
set -euo pipefail
app="$(realpath "$1")"
out="$RUNNER_TEMP/fbmn-production-api"
test -s "$out/plan.json"
test -s "$app/dist/instance.public.json"
cp "$app/dist/instance.public.json" "$out/dist/instance.public.json"
cp "$app/scripts/order-runtime-boot.mjs" "$out/"
cp "$app/scripts/order-runtime-smoke.mjs" "$out/.order-runtime-smoke.mjs"
if env -i PATH="$PATH" HOME="$RUNNER_TEMP" bun "$out/order-runtime-boot.mjs" >"$RUNNER_TEMP/fbmn-order-runtime-smoke.log" 2>&1; then
  echo "Unconfigured Order runtime unexpectedly ran" >&2; exit 1
fi
grep -Fx 'FBMN_ORDER_RUNTIME_REFUSED' "$RUNNER_TEMP/fbmn-order-runtime-smoke.log"
bun "$out/.order-runtime-smoke.mjs"
rm "$out/.order-runtime-smoke.mjs"
