# LOT 07 — private catalog maintenance

This is an independent, owner-command-only DB data operation, not a backend
deployment, schema migration, or APK release. It never runs the legacy Tân Đô
seed. No real catalog payload, unit prices, promotional data, or credentials
are committed or uploaded as Actions artifacts.

The private input is gzip+base64 JSON with exactly format, effectiveDate
(YYYY-MM-DD, Vietnam time) and rows using the 23 LOT 03 catalog CSV columns.
Format 1 remains the original notebook-only, carton-only, no-image contract.
Format 2 supports independent source SKUs (no theme inference), NOTEBOOK
carton-only and STATIONERY retail/pack/both, including Thùng/Cây/Bao/Hộp.
A product sold as one whole Hộp may have no secondary pack. Every linked pack
price equals the approved base price times its confirmed quantity. Format 2 permits an explicitly imageless product when both imageKey and galleryKeys are empty; images can be added later through normal Admin controls. If media is provided, the primary key and every gallery key must be real UUIDv4 `.jpg` image keys (JPEG bytes) already uploaded to the existing Order catalog image bucket. A gallery without a primary image is invalid. Convert source PNG/WebP images to JPEG before upload; this matches the existing product API read/write contract.
The script first reconciles the exact live catalog, then verifies image MIME
and availability at the pinned Order image origin before backup and again
before any writes. An exact already-published no-op reports `mediaCheck:
not_needed` even if the image origin is temporarily unavailable; that result
confirms database identities, not media availability. A new payload with all media fields empty also reports `not_needed`; any supplied image remains subject to the unchanged checks.
Keep image assignments and payload private; never use external image URLs
as keys or publish catalog pricing in GitHub. Inactive packs require a valid
retail selling unit. Verify client compatibility before activating Hộp packs;
do not roll back to a runtime that cannot quote already accepted Hộp SKUs.
The operator provides the SHA-256 of the **uncompressed** JSON in the command.
The payload can be supplied privately via protected environment secret
`FBMN_CATALOG_PAYLOAD`, or the exact-run OIDC input service. Deploy only reviewed
`infra/catalog-import` modules at `fbmn-catalog-input`. Bind the base64 text as
the Worker secret `FBMN_CATALOG_PAYLOAD`. The Worker policy digest
`encodedSha256` is SHA-256 of the **exact base64 text**, NOT the command's
uncompressed JSON digest. Before allowing access, set `FBMN_CATALOG_INPUT_POLICY`
with these exact fields:

- `schema: 1`, `environment`: `"fbmn-catalog-read"` for check, or
  `"fbmn-instance-production"` for publish;
- `repository: {fullName: "milktea-cus/FBMN-Order", id: 1487165614, ownerId: 301684921, releaseActorId: 301684921}`;
- `sourceSha`: reviewed main SHA; `authorizedRunId`: the exact decimal Actions run ID as a string;
- `encodedSha256`: SHA-256 of the secret's base64 text;
- `expiresAt`: integer Unix seconds, no more than one hour in the future.

Dispatch the owner command on Issue #2, inspect the actual run event, source SHA,
actor and workflow, and set its exact run ID in the Worker policy while the
job prepares. The protected job polls the fixed endpoint for authorization for
at most two minutes. No other run is authorized. A failed authorization does
not write data. Disable/delete the temporary input service after the job; remove
any separately configured payload secret when no longer needed. The existing
APK/image workers are not modified.

Run only from Issue #2 as the current repository owner on reviewed green main:
- /catalog check <main SHA> <payload SHA256> — read-only schema and conflict check.
- /catalog publish <main SHA> <payload SHA256> — atomically create the catalog
  only on or after the source effective date (UTC+07). Never overwrite or
  reactivate existing products.

There is no DB staging command. Before the effective date, run `check` and keep
the reviewed payload outside the live catalog. This avoids early customer-visible
groups, Admin activation/discard bypasses and unbound staged effective dates.
The exact owner publish command authorizes the payload digest, including its date.
After publish, normal Admin controls remain available.

Publication uses the existing main-only `fbmn-instance-production`
environment. Store `FBMN_TURSO_PLATFORM_TOKEN` **only** as an environment
secret there, never as a repository/organization secret. It needs access to
read the exact fbmn-order database, create a recovery copy in its group,
and mint short-lived scoped database tokens. A database JWT alone cannot
create a provider backup. Do not reuse the Tân Đô credential.

An independent live `check` is optional. For it, provision the separate
`fbmn-catalog-read` GitHub environment with a custom branch policy allowing
only main. No additional app deployment or database is created. Its
`FBMN_CATALOG_READ_TOKEN` must be a short-lived **database-specific read-only**
JWT issued by Turso, e.g. `turso db tokens create fbmn-order --read-only --expiration 1h`.
Never put a platform or full-access credential in the read environment.
The job has no platform credential and cannot mint tokens; Turso enforces
read-only authorization. Both modes use the existing policy read token
and protected private payload delivery. The read environment and token
are not required for publish, which always performs its own live check
before backup and writes. No credential value is logged.

Both modes validate the entire payload before contacting the provider, exact
manifest/owner/main CI and independent environment target, then schema receipts,
foreign keys and catalog identities. Before any mutation, create a dedicated
recovery copy fbmn-order-cat-backup-<run ID> seeded from the exact production DB,
verify its host, group, schema receipts and catalog/lifecycle digest, recheck main
and catalog under the transaction. Publication requires the NPP to be running
both before backup and inside the write transaction; a Control pause or any
lifecycle revision change invalidates the prior authorization/backup snapshot.
The read-only check remains available and reports whether the NPP is paused.
Only fixed parameterized inserts are allowed;
an exact already-published retry is a no-op. Commit and post-commit
readback are verified. An ambiguous provider or commit result must be inspected
before another command. Backups are retained; never restore the whole DB over
unrelated new orders automatically. The backup is a recovery copy, not a
preview application or a new production target.

Excluded or unverified source rows and image assignments are separate. A
successful check does not prove customer order/device acceptance. The exact
operation scope and explicit owner command are documented in the [release
policy](fbmn-release-policy.md#lot-07--private-catalog-data-maintenance).
