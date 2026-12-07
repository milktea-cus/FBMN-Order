# LOT 00 architecture

Scope: app shells, API foundation, schema and CI. No login/ordering/stock logic or updater yet. No production deployment on a feature branch.

| Surface | Contract |
|---|---|
| Customer | Tân Đô Order; package `vn.tando.order`; home, products, quick order, orders, account |
| Admin | Tân Đô Sales; package `vn.tando.sales`; dashboard, orders, customers, products, settings |
| API | Node 22 HTTP + TypeScript; `GET /healthz`, `GET /readyz`; all other paths fail closed until auth/routes are implemented |
| DB | Prisma 6.19.3, SQLite schema + libSQL adapter; local file in CI; remote Turso only with explicit credentials |
| Auth | Neon integration planned LOT 03; map external subject to User, normalize unique email, server-side role |
| Media | Cloudflare R2 planned LOT 01/04, separate private APK bucket |
| Push | FCM proposed LOT 06, durable DB inbox |
| APK release | LOT 01–02, per-flavor release keys and manifest, GitHub OIDC, immutable APK, update at startup |

VND stored as BigInt integer (future API encodes money as decimal strings, never floating-point); SKU quantities whole positive units in V1 foundation (confirm fractional units if needed). DB baseline includes constraints and indexes; future services must enforce ownership, status rules, transactionally consistent totals, and idempotency. Historical line snapshots and nullable product link protect purchase history. Sales reporting uses COMPLETED + completedAt, business time zone Asia/Ho_Chi_Minh. App has no fake login or fake orders; shell pages explicitly indicate future LOTs.

## Android scaffold
Flutter SDK 3.35.7 generates the standard Gradle wrapper and Android support files. `android_source/` is the checked-in native overlay; `scripts/bootstrap_android.sh` generates disposable `android/` and copies overlays without changing Flutter sources. Edit native source in overlay only. This avoids checking in binary wrapper files via the text-only bootstrap. Debug builds use SDK-generated default icon until approved assets. Release signing intentionally absent until LOT 01. The stable application IDs above are proposed and must be retained once distributed.

## Data model
User → optional Customer; Customer → addresses/orders; product group → SKU; order → snapshot lines/status history; notifications and device tokens scoped by user. Address snapshot and idempotency key on orders. No inventory tables. Foreign keys, uniqueness, nonnegative integer money, positive integer quantity (SQLite storage-class checks) and status/role checks in migration. Orders cannot be deleted casually; later business services must use explicit cancellation/audit.

## Dependencies
Direct and transitive dependencies are locked in backend/package-lock.json and apps/mobile/pubspec.lock. CI uses npm ci and flutter pub get --enforce-lockfile, with the initial lockfiles recovered verbatim from successful CI artifacts.