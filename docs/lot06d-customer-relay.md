# LOT 06D: Customer Relay integration and acceptance boundaries

Canonical plan: FBMN-Order issue #2. Paired implementation/tests: FBMN-Control PR #4. This document does not unlock production or replace LOT 06E provider/device acceptance.

## Actual data path

The shared Customer package `vn.fbmn.order` keeps one non-exportable Android Keystore P-256 installation key. Its installation ID is SHA-256 of the DER SPKI public key; requests carry DER ECDSA/SHA-256 signatures. The confirmed Resolver namespace selects the encrypted auth slot and immutable NPP HTTP transport. Push messages cannot choose a backend, restore a session or change a namespace.

`/api/v1/me/relay/{status,challenge,register,revoke}` uses the selected NPP's current authenticated Customer account. The NPP verifies the signature and exact account/instance before forwarding to the independently pinned Relay origin. Only a per-NPP Relay credential crosses that boundary. Customer Neon sessions stay at their own NPP. Public inventory/profile data cannot choose the Relay credential destination.

A new FCM token requires a one-use nonce delivered by FCM to that exact token. The HTTP challenge response contains only its ID and expiration, never the nonce. The native receiver accepts a nonce only for a pending local generation, installation, NPP and revision; it is retained only in RAM. Challenge messages are never displayed. Lost replies recover using a fresh signed status and a new compare-and-swap registration; startup never blindly adopts a remote active binding.

NPP `device_tokens` stores `relay/<installation>/<revision>` only. The actual token is wrapped in the separate Relay database. Each NPP has an independent Relay outbox lane alongside Admin FCM and Customer Web Push. An enqueue is durable acceptance, not proof of handset delivery. Relay sends a content-free refresh with NPP ID and binding revision; the app retrieves its authorized inbox from the current NPP. Old registrations cannot replay historical notification rows.

## Logout, switch, outages and restart

Secure-session clear first rotates the native generation, disables local delivery, clears challenge state and removes existing notifications. It retains at most a short-lived, one-use snapshot of the old identity and acknowledged/pending CAS epochs in RAM (no token, nonce or session). After AuthGate drains dispatched requests, native signs a status proof and bounded revoke candidates; a fresh signed status must confirm an unacknowledged active revision before it is revoked. If status fails, only the last acknowledged epoch may be revoked. A new native preparation discards the snapshot. No network response can reverse that local invalidation. Network timeouts or process death may still prevent remote cleanup; the handset remains fenced. Local and remote revoke both compare the signed binding revision; a delayed old logout cannot deactivate a newer binding. Switching NPP also closes the prior SessionManager/transport and clears image caches before mounting the new route/session tree.

The installation key survives ordinary logout and process restart, but is not exported or backed up. The binding metadata lives in no-backup private storage and is accepted only while the exact encrypted session slot and key exist. A missing installation key with retained identity fails closed; it is not silently replaced with another identity. Token changes are reconciled during authenticated resume/inbox refresh. Paused NPPs and disabled accounts cannot register or enqueue new pushes. Signed, account- and installation-scoped status and exact-epoch revoke remain available to an existing authorized Customer during PAUSE, so logout can reconcile a registration committed just before PAUSE. Status is read-only and cannot restore access, issue a nonce or start delivery. An offline revoke immediately disables the local NPP delivery reference; remote cleanup can fail without restoring access on the phone.

## Protected production inputs (LOT 06E, not configured by these tests)

- `FBMN_CUSTOMER_RELAY_ORIGIN`: independently verified public Relay origin, supplied by protected deployment policy, not copied from caller input or inferred from a public profile. It must be separate from Control/API/auth/image services.
- `FBMN_CUSTOMER_RELAY_TOKEN`: fresh canonical 32-byte base64url secret for this NPP only. Provision its SHA-256 under that exact NPP in Relay scope configuration. Never reuse the Connector wrapping/enrollment key, Turso token or another NPP's credential.

The Customer Firebase project/app is the shared Play application's own project. The platform service-account key and Relay wrapping key stay with Relay. NPP Admin Firebase projects/keys remain separate. No provider root key, raw FCM token, nonce or signing private key belongs in a repo, public manifest, log, QR or APK. Onboarding public URLs/IDs still come from Control's single inventory; genuine provider secrets are provisioned separately. Do not ask the owner to duplicate the database URL: `DATABASE_URL` is canonical and a matching legacy alias remains supported.

## Evidence that must be recorded before merge

Order CI must pass backend tests, Flutter analysis/tests, browser/PWA regressions, both Android flavor builds, native JVM contract tests and Customer Play bundle checks. Control's pinned cross-repository workflow must pass actual generated manifest/runtime validators, actual Connector lifecycle and real Order-to-Relay HTTP/DB integration with two isolated NPP databases. Inspect both bot review bodies, not only status badges. Record exact commit/run references in issue #2.

These tests replace neither external Neon identity verification nor a Firebase delivery/Android Keystore test on a physical device. The provider responses and FCM sender in CI are explicit fixtures; protocol handlers, signatures, local DB migrations, outboxes and HTTP services are real. No production backup, migration, deployment or signed release is implied. LOT 06E must verify provider scopes, backup/restore, device nonce delivery, offline logout/switch, process restart, token rotation and production APK signatures before activation.
