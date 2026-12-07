# FBMN Order

Master plan for this initial instance: [Issue #2](https://github.com/milktea-cus/FBMN-Order/issues/2).

Flutter/Dart Customer Android (one common Google Play application), per-NPP Admin Android and Customer PWA; Node.js TypeScript REST, Prisma/libSQL/Turso. Each NPP has independent backend/database/auth and provider resources; FBMN Control will manage the registry and Owner lifecycle. No preview deployment.

- `config/`: non-secret instance and platform manifests; blank clone template.
- `infra/instance/`: strict config validation and protected target preflight.
- `apps/mobile/`: shared Flutter source, separate Android and PWA delivery.
- `backend/`: REST and local migration/test foundation.
- [Instance and Connector v1 contract](docs/fbmn-instance-contract.md).

Production remains fail-closed pending verified independent infrastructure and migration of legacy release targets. **Do not run the inherited Tân Đô production commands, seeds or deploy recipes.** No live DB or provider secret is needed in CI.

## Local QA

Use Node 22 and Flutter 3.35.7. Only use a disposable local DB.

```sh
python3 infra/instance/manifest.py
python3 -m unittest discover -s infra/ci -p 'test_*.py'
cd backend
npm ci
export DATABASE_URL="file:$PWD/prisma/dev.db"
export TURSO_DATABASE_URL="$DATABASE_URL"
npm run db:generate
npm run db:migrate:local
npm run build
npm start
```

```sh
cd apps/mobile
bash scripts/bootstrap_android.sh
flutter pub get --enforce-lockfile
flutter run --flavor customer -t lib/main_customer.dart
# admin: flutter run --flavor admin -t lib/main_admin.dart
```

PR → exact-head CI → inspect CodeRabbit/Codex advisory reviews and fix material issues → merge → exact-main CI → production only when prerequisites are verified → update Issue #2. Never publish a debug APK.
