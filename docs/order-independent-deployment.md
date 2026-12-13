# Independent Order production deployment

Routine Order releases do not modify, deploy, or wait for FBMN-Control. Runtime Control Connector, Owner, Resolver, Relay and notification contracts remain unchanged.

1. Open a reviewed Order PR and require its exact CI to pass; merge and verify exact main CI.
2. For the first cutover, run `/check fbmn order <exact-main-sha>` as the owner on Order issue #2. This verifies the protected target, exact reviewed archive, existing Prisma service and production branch, runtime credential configuration, existing public API, and actual Turso schema/receipts. It cannot deploy, promote, stop, or mutate the database.
3. Run `/deploy fbmn order <exact-main-sha>` on the same issue. It uses the existing Order-scoped Prisma GitHub OIDC exchange, exact digest-verified main CI archive, and existing protected runtime inputs. It refuses a different service/database, unreviewed source, unknown active versions, or an unexpected schema.
4. An unpromoted candidate is a version of the **same existing service**, not a new preview environment. Prove its revision, readiness, authenticated release-check and access state before promotion. Verify the stable origin before stopping only the predecessor. Preserve existing runtime variables and do not re-pair or change the NPP state.
5. If the exact reviewed additive price-schema migration is still pending, verify the compatible runtime, create and verify a Turso recovery copy, apply only the migration and receipt in one transaction, and verify actual schema/readback. If already current, no backup or DDL. Future migrations must extend the explicit reviewed schema plan and compatibility tests; no general unreviewed SQL runner. Never automatically restore a stale DB backup. Ambiguous deployment history fails closed for operator inspection.
6. Verify the public API again. Publish APKs/PWA only if their code changed.

## One-time protected credential handoff

Keep the existing `fbmn-instance-production` main-only policy and `FBMN_POLICY_READ_TOKEN`. Reuse the retained exact Order values for `FBMN_ORDER_CONTROL_WRAP_KEY`, `FBMN_FIRST_NPP_RELAY_TOKEN`, `FBMN_ORDER_WEB_PUSH_EDGE_KEY`, `FBMN_ORDER_WEB_PUSH_VAPID_JWK`, and existing Turso platform authorization `FBMN_TURSO_PLATFORM_TOKEN` in the Order protected environment. These are not new keys. Never print, rotate, expose in source or issue comments, or add a Prisma workspace token. If a value is absent or invalid, the preflight refuses safely; use an authorized secure transfer of the original value, not a replacement. The live rollout must pass before retiring any Control-side legacy incident/commissioning flow.

The pre-existing first-schema commissioning and incident resume commands stay separate and retain their protections. Do not run Control's legacy Order rollout concurrently with the new Order workflow. The new workflow has no Control repository checkout, Control secret read, or Control provider mutation.
