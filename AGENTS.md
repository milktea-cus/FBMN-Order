# Tân Đô engineering contract

Follow Issue #1 and its LOT sequence. Open a PR for each LOT; link Issue #1 without automatically closing it. Require exact-head PR CI green and review before merge. CodeRabbit and Codex are advisory tools for PR review only; the repository owner decides which findings require a fix and authorizes merge. Ignore non-blocking findings when accepted by the owner. Never make bot approval, a clean-review receipt, or a review status a production gate. Do not invent additional approval stages. Main CI must pass before production changes; no preview deployments. Do not claim completion without evidence.

- Flutter/Dart, one codebase, two separate Android app IDs. Do not change application IDs or release signing identities after first release.
- Backend owns auth, roles, pricing, order totals, status transitions and reports. Never trust client-supplied role or totals.
- Never manage inventory. Preserve historical SKU/price snapshots; use idempotency for order intake. VND integers and explicit quantity rules; business dates Asia/Ho_Chi_Minh.
- No secrets, live customer data, tokens or keystores in code, commits, logs or build artifacts. No real data in CI. Use isolated local SQLite tests.
- Never apply a migration to production without verifying the target, reviewing SQL and backup/recovery plan. Prisma local migrate is not a remote Turso migration tool.
- LOT 01–02: independently signed APK release channels via private R2 and shared updater; no public V1.0 or debug signing. Require native verification and real-device update acceptance.
- Add tests, document decisions and blockers; record PR/CI/deploy/release evidence in Issue #1.

- LOT 11C onward: after publishing an IndexedDB-capable Customer Web build, never roll back production Pages to cookie-only/pre-11C assets on the same origin. Preserve generation fencing, orphan cleanup and draft claims; use a compatible forward-built rollback or explicit cleanup maintenance release. Validate this gate and iPhone acceptance in LOT 11F (docs/lot11c-indexeddb.md).
