# FBMN Order

Master plan for this initial instance: [Issue #2](https://github.com/milktea-cus/FBMN-Order/issues/2).

Flutter/Dart Customer Android (one common Google Play application), per-NPP Admin Android and Customer PWA; Node.js TypeScript REST, Prisma/libSQL/Turso. Each NPP has independent backend/database/auth and provider resources; FBMN Control will manage the registry and Owner lifecycle. No preview deployment.

- `config/`: non-secret instance and platform manifests; blank clone template.
- `infra/instance/`: strict config validation and protected target preflight.
- `apps/mobile/`: shared Flutter source, separate Android and PWA delivery.
- `backend/`: REST and local migration/test foundation.
- [Instance and Connector v1 contract](docs/fbmn-instance-contract.md).

Production remains fail-closed pending verified independent infrastructure. The API/Turso/PWA/Admin workflows and the separate canonical Customer Play workflow now execute read-only protected-policy preflight only; they cannot deploy, migrate, obtain provider OIDC tokens or release artifacts. See the [release policy contract](docs/fbmn-release-policy.md). **Do not run the inherited Tân Đô production commands, seeds or deploy recipes.** No live DB or provider secret is needed in CI.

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
# Offline fixture, no production service or network permissions:
bash scripts/build_offline_qa.sh customer
# Admin fixture: bash scripts/build_offline_qa.sh admin
```

For connected local integration QA only, use your own test DNS names resolving to a local test host, with trusted HTTPS certificates on port 443 (e.g. local reverse proxies to the disposable API and a local image fixture). Do not disable TLS validation, point at Tân Đô, or create a cloud preview. Set the same independently controlled image origin in the backend process and the Flutter build:

```sh
# Replace example names with your own reachable local test hostnames.
export FBMN_API_ORIGIN=https://api-qa.example.invalid
export FBMN_IMAGE_ORIGIN=https://images-qa.example.invalid
# Restart disposable backend with FBMN_IMAGE_ORIGIN and independent test auth.
flutter run --flavor customer -t lib/main_customer.dart \
  --dart-define=FBMN_API_ORIGIN="$FBMN_API_ORIGIN" \
  --dart-define=FBMN_IMAGE_ORIGIN="$FBMN_IMAGE_ORIGIN"
# Use --flavor admin -t lib/main_admin.dart for Admin.
```

Without test TLS/auth/image fixtures, use the offline QA APK or unit/widget/browser fixture tests; empty origins intentionally cannot access a server. These commands are not provisioning instructions or authorization to deploy.

PR → exact-head CI → inspect CodeRabbit/Codex advisory reviews and fix material issues → merge → exact-main CI → production only when prerequisites are verified → update Issue #2. Never publish a debug APK.
