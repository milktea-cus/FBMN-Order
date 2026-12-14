# FBMN Order independent Customer PWA publication

Production only, in this repository. Existing direct-upload Pages project `fbmn-order`
(account pinned in `order_pages_policy.py`, project ID pinned from provider inventory),
canonical origin https://fbmn-order.pages.dev, branch main. No new project,
preview deployment, Control checkout, backend/DB migration or APK build.

1. Merge reviewed PR after scoped CI is green. Exact main CI must also pass, including
   customer-web. CI retains the tested, versioned PWA archive and source/run/attempt
   receipt. It has no provider credential. A publish consumes that artifact from its
   exact successful main producer, validates the GitHub ZIP digest and every package
   byte, and refuses missing, expired, mismatched or failed producer evidence.
2. The authorized owner posts `/deploy web production <exact-main-sha>` on Issue #2.
   Existing protected `fbmn-instance-production` target policy and exact PR/main checks
   are reused, not the obsolete global productionEnabled switch. Backend and PWA
   share the existing production concurrency group. No automatic preview.
3. Verify live backend readiness, authenticated Web Push issuer, correct web auth
   origin, and identical reviewed backend/runtime inputs if the live source is an
   ancestor of main. If runtime inputs changed, first use the independent Order
   backend rollout. An already-compatible frontend-only revision needs no backend
   deployment.
4. Read existing Pages project through an FBMN-account-scoped API token with
   Cloudflare Pages Edit permission. The workflow prefers the existing protected
   secret `FBMN_PAGES_API_TOKEN` if present; otherwise it accepts the conventional
   `CLOUDFLARE_API_TOKEN` only for the pinned FBMN project. Never reuse a Tan Do
   token. If neither valid credential exists, provision/reuse an authorized Pages
   Edit token in the existing Order production environment; no token is created
   by this change. Reuse the existing `FBMN_ORDER_WEB_PUSH_EDGE_KEY` to initialize
   the missing encrypted Pages production binding, only when no production
   deployment exists. Do not overwrite an existing secret or alter preview settings.
5. Upload the sealed asset directory with reviewed Pages Functions using the
   previously pinned Wrangler version, explicit branch main and source SHA.
   Verify canonical production deployment metadata, exact live HTML/service worker,
   main JS and other versioned asset bytes, cache/MIME, public legal URLs,
   unauthenticated session/auth and edge-to-API proof. Only successful smoke
   yields publication-proof. No claim of successful release on upload alone.
   If upload succeeds but smoke fails, inspect the canonical deployment and
   preserve evidence before any recovery; do not blindly retry or use a preview.
   A failed or expired artifact requires fresh exact-main CI, not a rebuild
   hidden inside the release workflow.

The existing direct APK release paths and Google Play policy are unchanged.
