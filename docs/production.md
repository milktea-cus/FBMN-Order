# Production runbook — LOT 00

No preview deployments. This PR must not write to production resources or publish APKs. Existing repository was empty; minimal README initial commit permits feature PRs.

## Runtime
- Target: owner-provided Prisma project; Vercel unavailable per owner. Read-only inspection in LOT 00 confirms the project's production main branch and connected GitHub installation; no Prisma Compute app exists yet. Host/service deployment and production OIDC remain unverified. Do not create a replacement DB or preview branch.
- Required secret config: `NODE_ENV=production`, `TURSO_DATABASE_URL` (libsql://), `TURSO_AUTH_TOKEN`, platform PORT. Production startup fails if missing/wrong scheme. `DATABASE_URL` is only for local Prisma CLI generation/migrations; do not point at Turso.
- Neon auth/email integration and FCM credentials are later LOTs. No token values committed.
- Start backend after build via npm start, bind 0.0.0.0:$PORT. /healthz = liveness; /readyz = schema access. Verify both after deployment, no fake customer writes.

## Migration
Prisma v6 SQLite/Turso docs: https://www.prisma.io/docs/orm/v6/overview/databases/turso
CI uses disposable local SQLite and Prisma migrate deploy. Remote Turso is not directly migrated via Prisma Migrate. Review checked-in SQL, verify exact remote DB and current schema, backup/recovery, apply once through authorized Turso CLI/approved migration path, track migration checksum, verify schema; never blindly rerun or apply on an unverified DB. No production migration has been performed.

## Release gate
LOT 01–02 implement private R2 publishing, durable signing and native updater as specified in Issue #1. Never distribute these debug test APKs. CI green alone is not production/UAT evidence. Require exact main SHA CI + Codex review clean; capture deployment smoke and, for public release, signed APKs, hash/version, URLs and both real-device update tests.
