# Tân Đô Sales & Order

Master plan: [Issue #1](https://github.com/doduytan750-arch/tando/issues/1).

Flutter/Dart Android (Admin + Customer), Node.js TypeScript REST, Prisma SQLite/libSQL/Turso. LOT 00 is a foundation, not a usable ordering release. Auth, orders, notifications and signed R2 update belong to later LOTs. No inventory.

## Structure
- `apps/mobile`: one Flutter codebase, two flavors and entrypoints.
- `backend`: REST health/readiness endpoints, typed Prisma client, initial business schema and migration, tests.
- `docs`: architecture, runbook and acceptance.
- `.github/workflows/ci.yml`: backend validation, Flutter analysis/test and two Android debug test builds. No preview deployment or production release from PR.

## Run locally
Use Node 22 and Flutter 3.35.7. Only use a disposable local DB for development.
```sh
cd backend
npm ci
export DATABASE_URL="file:$PWD/prisma/dev.db"
export TURSO_DATABASE_URL="$DATABASE_URL"
npm run db:generate
npm run db:migrate:local
npm run build
npm start
```
GET /healthz checks process liveness. GET /readyz checks the initial DB schema; no business data is returned.

```sh
cd apps/mobile
bash scripts/bootstrap_android.sh
flutter pub get --enforce-lockfile
flutter run --flavor customer -t lib/main_customer.dart
# admin: flutter run --flavor admin -t lib/main_admin.dart
```

## Delivery
PR → CI green → Codex review clean → merge → main CI green → production when applicable. Never publish a debug APK. No preview deploy. See [production runbook](docs/production.md).