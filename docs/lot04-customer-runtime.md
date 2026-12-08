# LOT04 Customer runtime isolation (local/CI)

Only the shared Android Customer uses the resolver. Admin and PWA remain on their
own deployment and do not accept runtime backend URLs. Production is deliberately
unconfigured until LOT06 supplies the verified resolver, App Link host and relay.

Build-time public trust anchors: FBMN_RESOLVER_ORIGIN (HTTPS), FBMN_LINK_ORIGIN
(HTTPS), FBMN_LINK_HOST (same host, Android manifest). No API token, provider
secret or direct NPP origin belongs in these settings. The default Android link
host is an unconfigured .invalid placeholder. LOT06 publishes assetlinks.json for
the actual signing certificate and verifies both host configuration values match.

Resolver POST /api/v1/resolve {code, protocolVersion:1} returns
{route:{status:"active",instanceId,code,name,apiOrigin,authOrigin,authIssuer,
imageOrigin,logoKey?,revision,expiresAt,protocolVersion:1,apiVersion:1}}.
Trusted HTTPS resolver plus strict parsing is the trust boundary in this client;
LOT06 must verify registry/provider ownership and implement rate limits. No
redirects or arbitrary URLs in a QR/code. Route metadata expires within 24h; on
expiry only the same confirmed target/branding can be renewed automatically.
Changed identity/origin/branding needs re-selection and a fresh login.

Keystore aliases, encrypted files and associated data derive from the immutable
instance ID, API origin and auth issuer. Android persists only the public route
code outside that store. A switch checks ambiguous checkout state, explicitly
confirms, closes the prior SessionManager, clears local credentials, drains
sign-out work, closes transport, clears image cache, and mounts a new app scope.
Old server carts/orders are not moved or deleted. Native Customer has no durable
offline draft queue in the existing architecture; PWA offline data is isolated
by deployment origin and login scope. Do not introduce a cross-NPP queue.
Shared Customer legacy FCM registration/display is denied on both Dart and
Android until LOT06 implements a tenant-bound relay. Admin FCM is unchanged.
Customer in-app inbox stays on the selected backend.

QR uses Google Code Scanner on supported Play Services devices; manual code
and paste-link remain available if scanning is unavailable. Production App Link
verification requires LOT06 association; no preview deployment.

Local fixture tests use distinct A/B origins, stores, same IDs, no real backend.
CI tests and actual Android build must be green before merge. No APK release,
production deployment or real DB mutation is part of this LOT.
