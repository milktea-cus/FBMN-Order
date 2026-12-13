#!/usr/bin/env bash
set -euo pipefail
app="$(realpath "$1")"
plan="$(realpath "$2")"
shared="$(cd "$(dirname "$0")" && pwd)"
instance="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).instance' "$plan")"
[[ "$instance" == "fbmn-order" ]]
out="$RUNNER_TEMP/fbmn-production-api"
test ! -e "$out"
mkdir -p "$out/dist"
# Generate and compile using the project's existing Prisma 6 lockfile.
# Only reviewed server output and production dependencies are shipped.
DATABASE_URL=file:./build-only.db npm --prefix "$app" run db:generate
npm --prefix "$app" run build
cp "$app/package.json" "$app/package-lock.json" "$out/"
npm --prefix "$out" ci --omit=dev --ignore-scripts --no-audit --no-fund
mkdir -p "$out/node_modules/.prisma"
cp -R "$app/node_modules/.prisma/client" "$out/node_modules/.prisma/"
cp -R "$app/dist/src" "$out/dist/"
cp "$shared/first-schema-core.mjs" "$shared/production-api-boot.mjs" "$out/"
cp "$plan" "$out/plan.json"
# Keep the generated client/WASM/runtime package files intact; Bun runs this
# exact package directory. Do not bundle or copy environment files/databases.
mv "$out/production-api-boot.mjs" "$out/index.mjs"
printf 'import("./index.mjs").catch(()=>{console.error("FBMN_PRODUCTION_API_REFUSED");process.exit(1);});\n' > "$out/index.js"
# The real production entrypoint refuses missing credentials.
if env -i PATH="$PATH" HOME="$RUNNER_TEMP" bun "$out/index.js" >"$RUNNER_TEMP/fbmn-api-smoke.log" 2>&1; then
 echo "Unconfigured production API unexpectedly ran"; exit 1
fi
grep -Fx 'FBMN_PRODUCTION_API_REFUSED' "$RUNNER_TEMP/fbmn-api-smoke.log"
# Exercise precisely the shipped generated client and HTTP adapter with a
# temporary LOCAL database. This test file is not part of the deploy artifact.
cp "$shared/production-api-smoke.mjs" "$out/.smoke.mjs"
bun "$out/.smoke.mjs"
rm "$out/.smoke.mjs"

