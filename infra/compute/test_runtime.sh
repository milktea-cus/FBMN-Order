#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
pid=""
cleanup() {
  if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
export NODE_ENV=test
export DATABASE_URL="file:$tmp/local.db"
export TURSO_DATABASE_URL="$DATABASE_URL"
unset TURSO_AUTH_TOKEN NEON_AUTH_BASE_URL TANDO_AUTH_ORIGIN
npm --prefix ../../backend run db:migrate:local
PORT=18080 bun dist/src/index.js > "$tmp/api.log" 2>&1 &
pid=$!
for attempt in $(seq 1 20); do
  if curl --silent --fail --max-time 2 http://127.0.0.1:18080/healthz > /dev/null; then
    break
  fi
  kill -0 "$pid"
  sleep 1
done
curl --silent --fail --max-time 5 http://127.0.0.1:18080/healthz | jq -e '.status == "ok" and .service == "tando-api"'
curl --silent --fail --max-time 5 http://127.0.0.1:18080/readyz | jq -e '.status == "ready"'

# Verify the actual Compute bundle can initialize a disposable empty local
# database using exactly the same reviewed first-schema code as production.
# No production endpoint or credential is used here.
BUNDLE_TEST_DB="$tmp/compute-first-schema.db" node --input-type=module <<'NODE'
import { createClient } from "@libsql/client";
import { runMaintenance, inspect, reviewedPlan, packPlan } from "./dist/scripts/turso-production.mjs";
const plan = reviewedPlan();
if (packPlan().schema.length !== 2) throw Error("Bundled pack plan invalid");
const db = createClient({url: "file:" + process.env.BUNDLE_TEST_DB});
try {
  const first = await runMaintenance(db, "initialize-empty", plan);
  if (first.state !== "INITIALIZED") throw Error("Bundled first-schema initial apply failed");
  const second = await runMaintenance(db, "initialize-empty", plan);
  if (second.state !== "INITIALIZED") throw Error("Bundled first-schema repeat not a no-op");
  const found = await inspect(db, plan);
  if (found.state !== "INITIALIZED") throw Error("Bundled schema receipt invalid");
} finally { db.close(); }
NODE

# Independent FBMN baseline: all thirteen migrations, no remote provider.
FBMN_BASELINE_LOCAL_DB="$tmp/fbmn-baseline.db" node --input-type=module <<'NODE'
import {createClient} from "@libsql/client";
import {baselinePlan,initializeEmptyBaseline,inspectBaseline} from "./dist/scripts/fbmn-baseline.mjs";
const db=createClient({url:"file:"+process.env.FBMN_BASELINE_LOCAL_DB});
try {
 const plan=baselinePlan();
 if((await inspectBaseline(db,plan)).state!=="EMPTY")throw Error("Expected empty FBMN fixture");
 if((await initializeEmptyBaseline(db,plan)).state!=="INITIALIZED")throw Error("FBMN baseline failed");
 if((await initializeEmptyBaseline(db,plan)).state!=="INITIALIZED")throw Error("FBMN baseline is not idempotent");
 const row=(await db.execute("SELECT paused,revision FROM npp_access_state WHERE id='local'")).rows[0];
 if(Number(row?.paused)!==1||Number(row?.revision)!==1)throw Error("Fresh NPP must remain paused");
} finally {db.close();}
NODE
