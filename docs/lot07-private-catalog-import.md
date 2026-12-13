# LOT 07 — private catalog maintenance

This is an independent, owner-command-only DB data operation, not a backend
deployment, schema migration, or APK release. It never runs the legacy Tân Đô
seed. No real catalog payload, unit prices, promotional data, or credentials
are committed or uploaded as Actions artifacts.

The private input is gzip+base64 JSON with exactly format=1, effectiveDate
(YYYY-MM-DD, Vietnam time) and rows using the LOT 03 catalog CSV columns.
The first batch is notebook-only, carton-only, no image references; each pack
price must equal its base/variant price times its confirmed carton quantity.
The operator provides the SHA-256 of the **uncompressed** JSON in the command.
The payload can be supplied privately via protected environment secret
FBMN_CATALOG_PAYLOAD, or the exact-run OIDC input service. Deploy only reviewed infra/catalog-import modules at fbmn-catalog-input; bind the private payload as a secret, exact authorized run ID, main SHA, payload digest, and expiry in the policy. Disable/delete the temporary input service after the job; no public or preview data route. The existing APK/image workers are not modified.

Run only from Issue #2 as the current repository owner on reviewed green main:
- /catalog check <main SHA> <payload SHA256> — read-only schema and conflict check.
- /catalog stage <main SHA> <payload SHA256> — insert all rows in one transaction,
  keep carton packs inactive, never overwrite existing data.
- /catalog publish <main SHA> <payload SHA256> — create or activate exact rows
  only on or after the source effective date (UTC+07). No early activation.

The protected environment needs an existing Turso platform credential with
access to read the exact fbmn-order database, create a recovery copy in its group,
and mint short-lived scoped database tokens. Use FBMN_TURSO_PLATFORM_TOKEN
in the protected environment. Do not reuse a legacy secret.
A database JWT alone is insufficient to create a provider backup. Never copy
the Tân Đô credential into this environment. No credential value is logged.

Check validates the entire payload before contacting the provider, exact
manifest/owner/main CI and independent environment target, then schema receipts,
foreign keys and catalog identities. Before any mutation, create a dedicated
recovery copy fbmn-order-cat-backup-<run ID> seeded from the exact production DB,
verify its host, group, schema receipts and catalog digest, recheck main and
catalog under the transaction. Only fixed parameterized inserts or activation
of exact previously staged carton rows are allowed. Commit and post-commit
readback are verified. An ambiguous provider or commit result must be inspected
before another command. Backups are retained; never restore the whole DB over
unrelated new orders automatically. The backup is a recovery copy, not a
preview application or a new production target.

A future-dated stage is visible in Admin only until its exact publish command.
Excluded or unverified source rows and image assignments are separate. A
successful check or stage does not prove customer order/device acceptance.
