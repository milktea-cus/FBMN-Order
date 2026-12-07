# LOT 08D — Backend/Turso quota

No schema changes, new dependencies, env variables, changes to API payloads,
authentication policy, price snapshots, or production deployment in this LOT.

## Changes and tradeoffs
- The durable push inbox remains transactional with the order. After successful
  checkout/admin create/edit/status (including idempotent replay), wake the local
  worker; a wake is a hint, not a delivery guarantee. Coalesce bursts; never
  perform FCM I/O inside the order transaction. Each instance still polls at
  startup and after 15 s when busy, then 30/60 s when idle. A crash or another
  instance committing work can add up to 60 s discovery delay, plus bounded
  backlog/FCM latency and retry backoff. Same persistent lease, retry, dedupe,
  recipient/channel/time checks; no historical push replay.
- Idle steady-state poll frequency: one poll/minute instead of
  four/minute, 75% fewer poll iterations (two DB queries per empty iteration).
  Per instance this is about 2,880 instead of 11,520 empty-poll DB statements/day,
  assuming uninterrupted idle and no health/read traffic. Not Turso billed rows
  or a measured production reduction. Active workloads vary.
- Bulk createMany for administrator inbox rows and up to 100 outbox candidates,
  retaining the composite uniqueness/race fallback without modifying sent rows.
  Select only keys for due delivery candidates and only fields used at send time.
  Device registration checks existing ID/token with one OR query in the same
  transaction; conflict/rebind behavior remains unchanged.
- Catalog searches select only summary columns and variant price/active fields;
  no descriptions, option values, or variant images in list queries. Detail
  endpoints retain full payload; hasVariants and min/max semantics unchanged.
- CRM page query fetches bounded addresses on the original customer page,
  avoids re-reading the customer page, and short-circuits empty pages.
  At most one lookahead customer's bounded addresses are fetched. Preserve
  integer totals, calendar boundaries, reconciliation, filters, and pagination.
- Outbox metrics: redacted aggregate poll/error/candidate/claim/accepted/retry/
  discarded counts every 15 minutes; no tokens, account IDs, order IDs, raw
  DB errors, SQL parameters or customer data. No additional DB reads for metrics.

## Verification and production measurement
CI uses disposable SQLite and mocked FCM. Regression coverage: scheduler idle,
wake, non-overlap, retry/stop; bounded bulk dedupe, read/rebind exclusion;
existing intake, auth, CRM/reconciliation, catalog, Flutter cache/notification
and Android builds. No real production customer data or FCM credentials in CI.
No new index or production migration: keep existing schema proof. A further
index requires production query-plan/row-read evidence and a separately reviewed
pinned migration with backup; do not add speculative indexes.

After LOT 08E and exact main CI: compare equivalent periods in Turso dashboard
(rows read/written, requests, latency) against order volume and active devices,
inspect only redacted aggregate worker logs, smoke both APKs on real Android
(notification arrives, order opens, logout/rebind isolation). Verify auth,
checkout idempotency and report reconciliation. If latency regresses or queue
backs up, review these metrics and adjust fallback interval in a gated PR.
