# Offline QA — xem và bấm thử hai app Android

This is an installable local test artifact, **not a deployment or public release**. It contains the existing Flutter screens and synthetic in-memory Auth API only, no live data, credentials, OTP mail, or product endpoints. The separate QA entrypoints are debug-only; production entrypoints and their exact IDs/signing remain unchanged. The QA build runs in a temporary copy with distinct package IDs `vn.fbmn.sales.qa` / `vn.fbmn.order.qa`, visible QA labels and a persistent offline notice. APK verification rejects INTERNET or REQUEST_INSTALL_PACKAGES permissions. Native updater/auth channels are removed in the isolated copy; no R2 publish or preview environment.

After CI Android succeeds, open the successful run's Artifacts section, download the matching `fbmn-admin-offline-qa` or `fbmn-customer-offline-qa` ZIP, unzip and install `fbmn-admin-qa.apk` or `fbmn-customer-qa.apk`. Android 6+ required. If an earlier QA APK has a different ephemeral debug signer, uninstall only the QA app first. Do not uninstall a production app.

Sample local login: `qa@fbmn.invalid` / `FBMNQA123`. Sample OTP `123456`. Customer signup accepts only .invalid email addresses; no mail is sent. Profile and address changes are local memory only and disappear after process restart. Catalog, orders and reports in this fixture may be empty; it does not implement the full backend. No actual production auth, orders, catalog or updater acceptance is implied by these artifacts. Never enter real credentials or customer information in QA.

CI artifacts retain 7 days and may be downloadable by GitHub users because this is a public repository; they contain synthetic data only. They cannot replace a production APK.
