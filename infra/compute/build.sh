#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# Preserve the independent locked Prisma 6 backend. The deployment CLI is Prisma 8,
# not a migration or upgrade of the ORM.
export DATABASE_URL="file:./build-only.db"
npm --prefix ../../backend ci
npm --prefix ../../backend run db:generate
npm --prefix ../../backend run build
# Check the actual pinned Composer API types, not just imports of descriptors.
../../backend/node_modules/.bin/tsc --allowJs --checkJs --noEmit --strict --skipLibCheck \
  --target ES2022 --module ESNext --moduleResolution Bundler service.mjs module.mjs prisma.config.ts
rm -rf dist
mkdir -p dist/src dist/node_modules/.prisma
cp -R ../../backend/dist/src/. dist/src/
# Optional generated, strictly allowlisted public metadata. No runtime secrets.
if [ -f ../../backend/dist/instance.public.json ]; then
  cp ../../backend/dist/instance.public.json dist/instance.public.json
fi
cp service.mjs runtime.mjs dist/
# Bind the actual checked-out revision to the shipped bundle, not a caller header.
revision="$(git rev-parse HEAD)"
[[ "$revision" =~ ^[a-f0-9]{40}$ ]]
if [ -n "${GITHUB_SHA:-}" ]; then test "$revision" = "$GITHUB_SHA"; fi
printf 'export default "%s";\n' "$revision" > dist/revision.mjs
# Bundle only the reviewed immutable baseline into production Compute.
# This path matches the pinned migration's import.meta.url. No secrets stored.
mkdir -p dist/scripts dist/prisma/migrations/20261130000000_initial
cp ../../backend/scripts/turso-production.mjs ../../backend/scripts/fbmn-baseline.mjs dist/scripts/
cp ../../backend/prisma/migrations/20261130000000_initial/migration.sql \
  dist/prisma/migrations/20261130000000_initial/
mkdir -p dist/prisma/migrations/20261201000000_catalog_account
cp ../../backend/prisma/migrations/20261201000000_catalog_account/migration.sql dist/prisma/migrations/20261201000000_catalog_account/
mkdir -p dist/prisma/migrations/20261201010000_ordering
cp ../../backend/prisma/migrations/20261201010000_ordering/migration.sql dist/prisma/migrations/20261201010000_ordering/
mkdir -p dist/prisma/migrations/20261202000000_intake
cp ../../backend/prisma/migrations/20261202000000_intake/migration.sql dist/prisma/migrations/20261202000000_intake/
mkdir -p dist/prisma/migrations/20261202010000_sales_contact
cp ../../backend/prisma/migrations/20261202010000_sales_contact/migration.sql dist/prisma/migrations/20261202010000_sales_contact/
mkdir -p dist/prisma/migrations/20261202020000_direct_sales
cp ../../backend/prisma/migrations/20261202020000_direct_sales/migration.sql dist/prisma/migrations/20261202020000_direct_sales/
mkdir -p dist/prisma/migrations/20261202030000_customer_contacts
cp ../../backend/prisma/migrations/20261202030000_customer_contacts/migration.sql dist/prisma/migrations/20261202030000_customer_contacts/
mkdir -p dist/prisma/migrations/20261202040000_home_content
cp ../../backend/prisma/migrations/20261202040000_home_content/migration.sql dist/prisma/migrations/20261202040000_home_content/
mkdir -p dist/prisma/migrations/20261205000000_product_packs
cp ../../backend/prisma/migrations/20261205000000_product_packs/migration.sql dist/prisma/migrations/20261205000000_product_packs/
mkdir -p dist/prisma/migrations/20261206000000_customer_price_access
cp ../../backend/prisma/migrations/20261206000000_customer_price_access/migration.sql dist/prisma/migrations/20261206000000_customer_price_access/
for migration in 20261208000000_owner_staff_access 20261208010000_fbmn_catalog 20261209000000_control_connector 20261213000000_catalog_unit_price 20261215000000_control_customer_invitation; do
  mkdir -p "dist/prisma/migrations/$migration"
  cp "../../backend/prisma/migrations/$migration/migration.sql" "dist/prisma/migrations/$migration/"
done
node --input-type=module -e 'import("./dist/scripts/fbmn-baseline.mjs").then(m => {if(m.baselinePlan().receipts.length!==15)throw Error("Incomplete FBMN baseline")})'
node --input-type=module -e 'import("./dist/scripts/turso-production.mjs").then(m => {
  const p = m.reviewedPlan();
  if (p.schema.filter(x => x.type === "table").length !== 11 || m.catalogPlan().schema.length !== 7 || m.orderingPlan().schema.length !== 2 || m.intakePlan().schema.length !== 4 || m.contactPlan().schema.length !== 1 || m.directSalesPlan().schema.length !== 5 || m.salesPolishPlan().schema.length !== 1 || m.homePlan().schema.length !== 2 || m.packPlan().schema.length !== 2 || m.priceAccessPlan().schema.length !== 1)
    throw new Error("Unexpected bundled schema");
})'
# The Prisma client has dynamic imports of generated code. Ship it explicitly.
cp -R ../../backend/node_modules/.prisma/client dist/node_modules/.prisma/
# Resolve dynamic imports during external dependency assembly too.
mkdir -p node_modules/.prisma
cp -R ../../backend/node_modules/.prisma/client node_modules/.prisma/
test -s dist/node_modules/.prisma/client/index.js
# Local import checks; no external database or credentials needed.
bun -e 'const m=require("./dist/src/bootstrap.js"); if(typeof m.startApi!=="function") process.exit(1)'
bun -e 'const m=await import("./module.mjs"); if(!m.default) process.exit(1)'
