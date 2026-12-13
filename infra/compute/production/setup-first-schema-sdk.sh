#!/usr/bin/env bash
set -euo pipefail
shared="$(cd "$(dirname "$0")" && pwd)"
dir="$RUNNER_TEMP/fbmn-prisma-cli"
mkdir -p "$dir"
npm install --prefix "$dir" --ignore-scripts --no-audit --no-fund --save-exact prisma@8.0.0-rc.40 @prisma/compute-sdk@0.53.0 @prisma/management-api-sdk@1.110.0 typescript@5.9.3 @types/node@22.15.3
cp "$shared"/{prisma-api-deploy.ts,production-api-service.mjs,production-api-sdk-check.mjs,prisma-inventory.mjs,prisma-project-selection.mjs,prisma-repository-scope.mjs,prisma-service-prepare.mjs,first-schema-core.mjs,first-schema-cleanup.mjs} "$dir/"
cd "$dir"
node node_modules/typescript/bin/tsc --noEmit --allowJs --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler prisma-api-deploy.ts
node production-api-sdk-check.mjs
test -f node_modules/prisma/dist/prisma.js
