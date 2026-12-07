# LOT 04A — Catalog and customer account data

Owner decision: one category level grouping products; optional variants inside each product,
with one or two attribute names (e.g. flavor and package), each combination a stable independent SKU.
Base VND integer price inherited unless variant override; independent active flags, no inventory.
No hard-delete of published product/variant through API; archive by disabling. SKU and variant
identity cannot be changed; add a new variant and disable the old one. New SKUs are normalized
to uppercase; edits preserve the exact original SKU spelling of legacy products. New SKU
identities are checked transactionally against both products and variants (including disabled
rows) using ASCII case-insensitive, surrounding ASCII whitespace-trimmed comparison. A product with variants
is never sold as its parent SKU; LOT 05 must resolve variant ID and effective price server-side.
Customer search excludes disabled groups/products/variants; products with no active variants
are hidden. Group/product/variant edits require verified ADMIN. All amounts are bounded integer VND.

Customer account: multiple addresses retained (up to 100), optional coordinate pair per address, tax invoice
profile (legal name, tax code, billing address, email), scoped to the authenticated customer.
This stores invoice details only, not tax validation or actual electronic invoice issuance.
Location is optional, not a background tracking feature. Exact GPS and invoice information
are not logged or public. Customer order creation remains LOT 05.

## Deployment and migration
The four new tables are additive; the initial migration is unchanged. New production runtime
accepts either exact original schema or the exact extended schema with valid migration receipts.
Deploy reviewed new API first (no preview), before applying additive DDL. Existing app profile
and address endpoints remain compatible before migration; new catalog/invoice/location
endpoints require the new tables. Verify production API health and confirm a recoverable
Turso backup before writing. Only then owner may post
`/turso migrate-catalog <full-main-SHA> backup-confirmed` in Issue #1.
The migration checks exact original schema and administrator receipt under write lock,
applies the pinned CREATE TABLE/INDEX statements and receipt atomically, verifies exact
schema and foreign keys, and verifies again after commit. The maintenance workflow first
requires the live fixed production API to return exact 401 responses for catalog and new
account routes, rather than a baseline-only 404; it checks main/owner again before the
credentialed operation and repeats the catalog-capability/health smoke after commit.
No reset, no arbitrary SQL.
Do not roll back to an old runtime that rejects the extension; recover with forward fixes.
Do not deploy customer APK using new endpoints until migration and live smoke succeed.

Android: Admin catalog editor and Customer list/detail popup; account invoice fields, multiple
addresses and explicit one-shot foreground GPS stored only when saving an address. Customer top
actions reserve notification/cart, update and logout are in Account, no separate quick-order tab.
No actual cart, order or notification behavior is claimed. Both APKs are version 0.1.2+3;
do not release until the complete production rollout is ready. Real-device GPS, permission denial and image-picker
UAT are still required. No real customer data or live writes in CI.

## Product images — private R2, separate from APK releases
Use `tando-product-images` (new dedicated private bucket; the existing release bucket is untouched).
Production Worker `tando-catalog-images` with only native R2 binding IMAGES. No new credentials,
R2 public endpoint or preview. POST /v1/images accepts bounded JPEG and PNG (2 MiB) only after fresh
backend /admin/session validation over the exact pinned production HTTPS API origin. Reject
redirects, cookies and non-admins; never log session tokens. Native Android file picker
downsamples/re-encodes, removes metadata, requires no broad storage permission. Worker writes
an opaque UUID key create-only under catalog/. Public GET/HEAD only by that exact key through
the Worker; product photos must be non-sensitive because anyone with the photo URL can view it.
No arbitrary URL, list, overwrite, delete, or access to private signing material. Product/variant
references store validated image keys; backend verifies every non-null submitted reference via
HEAD on the fixed Worker. Omitted variant image inherits the product photo in the customer UI.
Replacing/removing a reference does not immediately delete immutable objects; orphan cleanup
requires a later reviewed maintenance procedure. Admin user must select and upload a photo;
no automatic photo scanning or access. Deploy Worker from reviewed exact main after CI,
create/verify private bucket and no previews, smoke /health and unauthorized upload, then
verify catalog images using an authorized real admin device without creating fake production
catalog data. Production deployment, migration, and both APK releases remain separate steps.

## Read-only production catalog audit

After exact-head PR CI and trusted review, merge and verify main CI. The owner can run
`/turso audit-catalog <full-main-SHA>` in Issue #1. This existing maintenance workflow
uses the fixed Turso target and a read transaction, verifies the catalog schema receipts,
and reads only the four catalog tables. It needs neither the original seed payload nor a
production deployment. Per owner request, reuse the existing repository Actions secret
`TURSO_MIGRATION_TOKEN`; no additional secret is required. If the existing credential
is a platform token, the fixed-target exchange requests a one-hour read-only JWT,
never a full-access JWT for audit. If it is already a database JWT, it is reused as-is
and may retain write privileges; a read transaction is not a credential downgrade.
The existing maintenance launcher performs the credential exchange and starts the
catalog reader with an empty inherited environment and only the database JWT via
stdin. The platform credential is not passed to catalog code. This is process
separation, not a security sandbox: the launcher still has the original credential
and a compromised runner could access it. The owner-requested reuse retains this
residual privilege; the reviewed audit uses only fixed SELECTs, no caller SQL.
Never print, persist, or expose either credential.
It keeps the existing shared maintenance concurrency gate to avoid overlapping a schema
operation, and its credentialed step is bounded to two minutes.
It reports only aggregate counts: app validation blockers,
API/identity compatibility, duplicate codes and combinations, prices, relationships,
active flags, and image-key format. Zero prices and inherited prices are counted separately;
image object availability is not checked. Malformed stored image keys are separate
integrity counts, not save blockers, because catalog GET sanitizes them to null.
The initial import remains unchanged.
No raw SKU, name, price, row ID, image key or customer data may enter public logs, CI fixtures,
issues or artifacts. If counts are nonzero, identify the matching records privately in the
Turso console before planning a repair. A clean result rules out the audited stored-data
conditions at that snapshot; it does not reproduce the user's unsaved Flutter form or
verify an installed APK. No SQL input, schema changes, data changes, release or deployment.

### Transparent popup artwork (popup-only fix)
- Admin popup picker preserves alpha by re-encoding to PNG; if needed it reduces dimensions to fit the existing 2 MiB cap. Non-popup uploads and opaque JPEGs retain the JPEG path.
- Worker serves immutable .png objects with image/png and validates bounded PNG framing and dimensions. Backend allows PNG only for popup references, verifies the exact matching MIME, and projects a legacy text-only fallback plus transparentImageKey for newer Customer clients. Existing JPGs and published drafts remain supported.
- Production sequence after merged main CI: deploy the existing image Worker from exact main (no preview); verify health, unauthenticated write rejection and live PNG GET/HEAD after an authorized upload. Deploy API, then Customer PWA and signed Customer/Admin APKs via the existing production procedure. Update Admin before editing PNG drafts; old Customer APKs receive readable text instead of failing the homepage. No migration. Re-upload original transparent art only after the rollout; existing flattened JPEGs cannot recover alpha.
