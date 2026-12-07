# LOT SKU-04A — production Google Play compatibility

The owner requested Google Play for Order and existing direct APK updates. No
package, secure storage, Firebase client, API, R2 updater, or durable signing
identity is changed. Sales remains a direct APK. Use one release version name,
even direct versionCode and the immediately following odd Play versionCode.
This release: 0.1.14, direct 16, Play 17. Future releases must increment both
monotonically (and check the actual highest Play code before release).

The customer production release restores the existing customer signing key via
the existing protected OIDC path. It builds and verifies a separate Play AAB
with the durable certificate, package vn.tando.order, API 36 or later and no
APK self-update code or install permission. The default paired release uploads
the verified AAB and public receipt as a GitHub Actions artifact **before**
building, verifying or publishing the direct APK. A failed Play build or
artifact upload stops paired APK promotion. A later APK publish/smoke failure
does not remove the saved Play handoff. No keystore or password is retained.
The direct APK scaffold is restored before the normal independent APK checks
and existing R2 publication protocol. CI builds an unsigned Play bundle with
synthetic config, not a preview deployment. The Play version opens the official
store on user request, and relies on Google Play for updates.

For an urgent direct-channel recovery, manually dispatch the same reviewed
production workflow, operation publish, customer channel, PUBLISH-customer,
and customer_distribution=direct-only. This deliberately skips Play tooling
without bypassing any CI, signing, minimum-version or R2 checks. A fresh
customer_distribution=play-only dispatch on exact current reviewed main
creates the AAB handoff without any R2 mutation, including when that direct
version is already published. Do not use a Play handoff until its source SHA,
version, signer, backend readiness and Play Console configuration are verified.
If main has advanced, use the next reviewed release version rather than trying
to re-release stale code. The owner issue command remains paired.

Direct-only skips Play tooling in production, not the exact-main CI gate. The
Play build check remains mandatory as part of the reviewed customer Android
job; no failed CI job is bypassed for recovery. Repair CI on reviewed main
before dispatch. After building the AAB, the runner also rechecks Worker
publish readiness through the authenticated verification request (including
current actor and exact main). This narrows but cannot eliminate the interval
between approval and Actions artifact upload. To stop an in-flight release,
disable publishing and cancel the run; withhold any previously exported AAB
from Play submission. The artifact itself is not a Play release.

## Required one-time Play Console setup before publishing

- If creating this app on Play, select custom **existing app signing key** before
  the first public release. Do not select a new Google-generated classical key.
  Use Google's official PEPK transfer of the existing customer private key
  encrypted to the exact Play Console key, performed only in an authorized secure
  environment. Never expose raw key files or passwords in a repository, chat or
  artifact. No key transfer is implemented or authorized by this PR.
- If an app already exists in Play Console, confirm package vn.tando.order and
  the app-signing certificate SHA-256 exactly match the existing direct APK
  certificate. The upload certificate must accept the signed AAB (or register
  a separate upload key in a later reviewed setup). Stop if either mismatches;
  never create a replacement package or rotate the existing signing key to
  work around a mismatch. Configure Firebase/API certificate fingerprints as
  applicable, including any Google Play additional signatures.
- Check current highest published/versionCode in both channels before releasing.
  Download the signed AAB from the customer production run. Upload to the
  existing app in Play Console, complete the applicable app access, Data safety,
  privacy policy, account deletion and production eligibility requirements.
  Submission/review and production availability are controlled by Google.
- Verify an existing direct APK upgrades in place (direct APK to newer direct
  APK; eligible Play account/device to Play) without uninstall, retaining the
  session and data. Same signing certificate/package and higher versionCode are
  necessary; Play eligibility/library and device compatibility also matter.
  Play-installed builds update via Play only. Keep the R2 channel for customers
  who have not moved to Play.

## LOT 04 data and production release gate

No real catalog payload is included here. Retrieve the private source workbook,
reconcile exact base SKU/variant and source unit/factor/price, obtain a verified
Turso recovery point, then stage inactive carton rows without overwriting existing
data. Migrate only after exact-main API readiness; independently verify the
schema. Release API, both APKs and PWA from reviewed main. Activate only
reconciled active-source positive-price packs after the clients are ready; never
infer prices. Verify representative retail/carton checkout and real-device
update. No migration, private import, production deployment or Play publication
is performed by this PR.


## LOT 04B — private catalog handoff

The 647 source carton rows (638 source-active, 185 source-active with positive
price) have been transferred to the encrypted production-only Compute variable
`TANDO_PACK_CATALOG_20261205`. The source contains no category changes. Only its
reviewed digest and aggregate counts are in Git. The unarmed compressed payload
does not authorize a database write.

After the current main CI/review and verified pack migration/backup, the operator
arms the secret as `stage:<exact reviewed main SHA>:<compressed payload>` and
deploys production through the existing owner command. The runner uses the fixed
Turso database, verifies migration receipts, matches the exact sellable product
or variant SKU and matching live retail unit, and inherits the existing local
category/name/image. It inserts only new inactive carton products and links in
one transaction; missing, ambiguous, conflicting, or unit-mismatched rows are
skipped and counted, not guessed. Missing prices remain zero and inactive.
No retail record, category, or existing pack is overwritten. Logs contain
aggregate counts only.

After verifying the real staged counts, production PWA and both signed direct
APK releases, the owner may explicitly arm `activate:<same reviewed SHA>:<payload>`
and redeploy. Only unchanged imported IDs with exact live base links, matching
prices, active source/base/group/variant, and positive prices can activate.
The stage and activation receipts are one-time data-operation receipts, so
cold starts, lost responses, and future deploys cannot reactivate an admin's
withdrawn pack or recreate a deleted one. Stale SHA commands are no-ops.
Set the variable to `disabled` after verification; retain the binding until a
later reviewed cleanup. Do not activate before both client releases or infer
a price from the retail price. Google Play handoff remains customer-only;
Admin remains R2-only.
