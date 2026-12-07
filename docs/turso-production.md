# Turso first production schema — owner-authorized maintenance

The live Compute API at https://ik5uf7pptx22qo81b0vzfr2e.sin.prisma.build passed liveness but failed readiness in run 46555981970. The Turso owner console showed database `tan-do` in organization `tando` and no visible tables, but web SQL execution failed; this is not sufficient proof of an empty database. No production DDL was applied.

The separate issue-comment workflow uses a database-scoped, short-lived read/write token `TURSO_MIGRATION_TOKEN` stored directly in GitHub Actions secrets by the owner (never in chat, repository, issue, or log). The existing Prisma runtime token is unchanged and never exported. Use the shortest practical token expiration; remove the migration secret and let the scoped token expire after the work. Do not invalidate the working runtime token.

1. The owner confirmed this is a newly created database with no data to export. The narrowly scoped `/turso initialize-empty <full current main SHA>` path is an exception for a provably fresh empty database only, not a backup attestation. It checks **all** sqlite_master objects, including internal tables, before attempting DDL and repeats the check under the write lock. No existing table data means the logical recovery baseline is empty; no physical backup is claimed. If any existing or unexpected objects are present, stop. Any later change to a nonempty production database still requires verified export/PITR and recovery. See https://docs.turso.tech/features/point-in-time-recovery and https://docs.turso.tech/cli/db/export.
2. Create a time-limited read/write token for `tan-do` only and save it as GitHub Actions repository secret `TURSO_MIGRATION_TOKEN`. After exact main CI/Codex pass, the owner posts `/turso inspect <full current main SHA>` on open Issue #1. Inspect is read-only; logs only schema object counts and a known state, never user data. EMPTY means zero schema objects including internal tables. NONEMPTY_OR_DIFFERENT or RECEIPT_MISMATCH is a hard stop.
3. After reviewing the pinned initial migration at `backend/prisma/migrations/20261130000000_initial/migration.sql` (Git blob cf28df4891f6d1b31ea0a404eadd49f0cc522d0f), the owner may post exactly `/turso initialize-empty <full current main SHA>`. This performs SELECT 1, read-only inspection, atomic empty-only DDL and the post-commit API smoke in one run; an exact previously initialized schema and checksum receipt is a no-op. The legacy `/turso initialize <SHA> backup-confirmed` remains supported but also requires the empty-schema check. There is no initialization on push, deploy, PR, rerun, service startup, or unauthenticated HTTP request.
4. The reviewed workflow checks the immutable main commit, exact merged PR review, CI, fixed repo owner ID, current permissions and exact command before and after dependencies install. The database URL is hard-coded to the approved Turso host (HTTPS). The locked libSQL client starts a write transaction and rechecks emptiness under the write lock, creates only the exact reviewed 10 business tables/indexes plus a checksum receipt table, verifies exact DDL and foreign-key integrity before commit, and verifies receipt after commit. Any nonempty schema aborts without writes. Never retry an uncertain commit automatically: inspect first. The separate smoke step checks the deployed backend and unauthenticated role boundaries; a smoke failure does not undo a committed migration.
5. A failed pre-commit transaction rolls back; if network loss makes commit outcome ambiguous, run inspect and compare the receipt and exact schema. Never drop existing tables or restore over live data blindly. For unexpected state, use the saved export/point-in-time recovery to a separate recovery database under owner approval, compare, then explicitly approve any cutover.

CI tests use only temporary local libSQL files, including nonempty refusal, rollback and receipt/schema mismatch. No production token in CI tests, no public backups/data artifacts, no APK publish or user creation. Actual remote transaction and app readiness remain unverified until the owner-authorized run.

Run 46562021730 reached the database client but failed with generic SERVER_ERROR; no SQL result or empty-state evidence was obtained. Maintenance now emits only allowlisted diagnostic codes and numeric HTTP status, and on SDK failure sends a read-only SELECT 1 via the official HTTP pipeline at the same fixed hostname (no redirects, no secret/response bodies logged). HTTP 401/403 indicates authorization refusal, 404 a missing endpoint/database or routing issue, 5xx provider/server failure; investigate the actual status rather than blindly rotating tokens. A successful HTTP probe does not itself authorize writes or prove the SDK transaction works. No new host or alternative database is guessed.

## 2026-12-01 Turso 400 diagnosis

Owner-authorized run 46564114816 passed exact main CI/Codex gates but failed before any schema read/write: libSQL SDK returned SERVER_ERROR HTTP_400; a separately constructed read-only v2 HTTP pipeline also returned HTTP_400. This is a bad-request response, **not** proof that the database is empty, that the API runtime token is valid, or that a migration is required. Do not blindly retry DDL. The next version normalizes common pasted JWT wrappers (quotes / Bearer prefix) only, checks for database JWT shape without printing or sending the malformed value, maps error-body text to closed allowlisted diagnostics (AUTH_TOKEN, DATABASE_TARGET, PROTOCOL_REQUEST, UNCLASSIFIED), and runs both v2 and v3 SELECT 1 probes against the same fixed Turso host only when the client fails. Neither the body nor the token is logged, and neither request alters data. If authentication remains invalid or the server rejects both protocols, an owner must correct the actual database-scoped credential or inspect the Turso project status; changing service or project is not an automatic workaround.

## 2026-12-01 credential correction after #15

Run 46566261224 reached the owner-only database operation, but the GitHub secret failed the database JWT shape check before any SQL. The master Issue #1 was reopened after an accidental auto-closure from an earlier PR reference. This patch adds conservative support for copying a full environment assignment or JSON {jwt} output from the official Turso token API. If an explicit Turso Platform credential was accidentally supplied, GitHub Actions may use it ONLY to verify the fixed pre-approved organization `tando`, database `tan-do`, exact hostname via the Turso Platform API and mint a **2-hour full-access database JWT in memory only**. This is not database creation, token rotation, broad privilege elevation, or permission to inspect other resources. The SDK first tests a JWT-shaped secret via SELECT 1; only an HTTP 400/401/403 auth/refusal allows platform lookup. Unrecognized tokens fail closed; no token, HTTP body, or signed JWT is logged/artifacted. Turso API request URLs are fixed, HTTPS, with redirects forbidden. A successful credential exchange does not waive the zero-schema checks or allow any DDL outside exact baseline. The owner should revoke/expire an accidentally saved broad Platform credential after verified migration, and use a dedicated Turso database JWT for normal operations.


## Production reusing existing Prisma Compute credential — LOT 03

GitHub production init 46568357275 was correctly blocked because the
separate `TURSO_MIGRATION_TOKEN` GitHub secret was not a database JWT. The
actual Compute service already has the encrypted `TURSO_AUTH_TOKEN` (and
`TURSO_DATABASE_URL`) provisioned by Prisma; **no secret is copied,
recreated, logged or disclosed** for this initial bootstrap.

A new owner-authorized production API deployment now uses that existing
Compute credential in its own runtime. It validates the exact approved
`libsql://tan-do-tando.aws-ap-southeast-1.turso.io` URL and supplies the
same secret to a bundled, content-hashed immutable first migration.
`runMaintenance` first executes a read-only SELECT 1 and exact schema
inspection, then starts DDL **only on an entirely empty sqlite_master under
the write transaction**, with checksum receipt and foreign-key verification.
If a previously fully initialized matching schema exists, it is read-only
and no-op. Any unexpected objects or connection failures fail closed and
keep /readyz from becoming ready; /healthz stays online. No unauthenticated
route can start DDL. No migration is triggered by CI or PR; deployment
still requires the owner's exact main SHA command, clean Codex receipt and
five passing CI jobs, then production smoke. After confirmation the
temporary bootstrap may be removed in a subsequent audited PR.

The separate GitHub Turso maintenance workflow stays available for future
explicit migrations but its bad secret is irrelevant to this Compute
startup path. Do not reset the database, rotate an existing working
Compute secret, or create another database.
