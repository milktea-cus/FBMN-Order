# LOT 10G — mobile UAT follow-up
Refs #1, #56, #66. Baseline: production Customer and Admin 0.1.10+11; signed manifests from runs 47067990957 and 47069338524. New release 0.1.11+12, both channels. LOT 11A retained; no Web publication.

- Featured category shortcuts use filled icons with accessible tint pairs, no surrounding Card or outlined tiles. Configured order, navigation, admin preview and large text remain supported.
- Catalog uses lazy two-product rows sized from each pair's actual name/price/unit text. Square image is preserved without cropping; remove the expanding spacer between name and price.
- Tap cart quantity to open a numeric input with existing value selected. Accept integer 1–999; no write on cancel/unchanged/invalid. Save once against the existing versioned cart, never a different line or refreshed revision. Server remains authoritative for prices and badge.
- Auth password visibility toggles without changing the value; defaults to hidden and resets on mode change, submit and logout.
- New orders from both channels get DH- plus 12 uppercase Crockford-style base32 characters (60 bits, no I/L/O/U). Existing unique constraint is authoritative; retry only identified code collision after idempotent reconciliation, max 3 attempts. Existing codes remain unchanged and searchable; lists ellipsize, details select full codes, exports retain exact codes. No SQL migration.
- Status chips: amber New, blue Confirmed, violet Delivering, green Completed, red Cancelled; shared across both apps, order details, progress, home and CRM history. Text remains visible without relying on color alone.
- Regression coverage for category layout/navigation, product text gap, cart validation and one-write badge, password visibility, status contrast and both order-creation paths/replay/collision.

Production only after exact-head CI and trusted review; main CI, backend deploy, read-only Turso verification, then sequential signed APKs. Physical-device UI and update acceptance pending.
