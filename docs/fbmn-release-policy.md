# FBMN release policy — LOT 01 and approved LOT 06E Customer APK exception

## LOT 06E — temporary Customer direct APK (approved 12 December 2026)

Issue #2 authorizes the canonical FBMN-Order repository to publish a temporary Customer APK before Play availability. This supersedes the original LOT 01 preflight-only / Play-only distribution rule for this specific path, not for legacy jobs or NPP clones.

- Use `/apk publish customer-app <exact-main-sha>` on the open master issue by the authorized owner. The reviewed `.github/workflows/apk-release.yml` validates protected platform policy, exact PR/main CI, live resolver/relay and public Firebase identity. The distinct Worker must be in exact-SHA publish mode with matching private R2 primary/backup markers, wrapping secret, OIDC audience, and provider-controlled `authorizedRunId` for that exact owner-command workflow run (set by the release operator after checking the issue comment and GitHub run metadata while the unsigned build runs; null in serve/disabled). Every active signer mode in the updated Worker checks the exact run ID, not just a job-selected audience. Customer key retrieval is restricted to a missing version and one candidate digest per run, bound by a create-only private receipt; no generic key-read route or key retrieval after staging. This limits cross-run/candidate access but does not make the approved runner's key custody non-exportable; immutable artifact staging, signature/package/hash verification and public download readback precede completion.
- `vn.fbmn.order` uses the permanent app-signing fingerprint recorded in `config/platform.json` and `infra/apk-release/signing-contract.json`, not the separate upload key. Direct APK uses an even versionCode and Play-compatible scaffold with no installer permission or updater provider. Later Play release uses a higher versionCode and the same app-signing certificate via PEPK import; the AAB is signed by the independent upload key. `playReleaseEnabled` remains false. Verify an actual device in-place Play update before claiming migration complete.
- Both encrypted copies are private. For the pinned Customer signer, bootstrap is disabled permanently. An authorized publish readiness check can repair a missing single replica from the matching authenticated surviving ciphertext, without returning key material in its readiness receipt; if neither copy exists, the signer differs, or both copies disagree, refuse signing. Never regenerate the key. Keep the wrapping secret recoverable. After release, switch the Worker back to serve mode, which cannot return signing material.
- The existing signing architecture restores the key only inside an exact-main protected GitHub-hosted signing job's temporary directory. A compromised authorized runner is still a key-custody risk; this is not an HSM/non-exportable remote signer. No keys/passwords in artifacts, logs, or repositories. The Worker verifies immutable object identity, checksum and run/candidate metadata; it does not independently parse APK signatures or attest the candidate beyond the trusted signing job's checks. A compromised approved signing runner could still submit invalid bytes. Changing to an artifact-bound remote signing service and independent Android verification is a separate architecture change. If an immutable stage becomes stranded by a main advance or changed candidate, retain the previous latest, use a higher even Customer versionCode, and release reviewed main; never overwrite the old stage.

## LOT 07 — private catalog data maintenance

The catalog-only scope is recorded in [Issue #2, catalog maintenance decision](https://github.com/milktea-cus/FBMN-Order/issues/2#issuecomment-7669486240). It is not an executed production approval. The authorized owner must issue the exact command on the open Issue #2 after the reviewed PR and exact main CI pass.

- Only the canonical repository (ID 1487165614), owner (ID 301684921), and protected `fbmn-instance-production` environment are authorized for the exact target `libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io`. No legacy, alternate or caller-selected DB.
- `/catalog check <exact-main-sha> <payload-sha256>` is optional and read-only: it uses a distinct main-only `fbmn-catalog-read` environment and a Turso-issued database-specific read-only JWT, never a platform credential. Keep the publish platform credential only in the production environment, not at repository/organization scope. Publication does not require this optional check environment; it runs its own live preflight.
- `/catalog publish <exact-main-sha> <payload-sha256>` authorizes only create-only catalog data in one transaction after the source effective date (Vietnam time) and a verified provider backup; NPP must be running and the lifecycle revision must match the backup under the same transaction. Exact retries may be no-ops. No stage, update, deletion, schema, API, APK, or deployment authorization.
- The digest covers the private JSON payload, including its effective date; no actual price rows, NET data, or credentials are committed. First catalog is carton-only notebooks with normal sale prices. Keep excluded/unverified rows separate. Runtime policy verifies the exact owner command, protected target, and reviewed main. See [maintenance procedure](lot07-private-catalog-import.md).

## Independent Order Customer PWA production

The existing Pages project has an exact-main, owner-only production upload path
specified in [Order Pages production](order-pages-production.md). This narrow
commissioning supersedes the LOT 01 preflight-only rule for PWA in the canonical
Order repository; it does not enable global production or legacy deployments.
No Control participation or extra project. The release verifies the actual
compatible live API, existing provider target, exact CI artifact, and canonical
live revision.

## Separation and safety boundary (original LOT 01 baseline)

The existing API, DB, PWA and Admin APK workflow files now run only a read-only preflight. There is one separate Customer Play preflight, restricted to the canonical FBMN-Order repository and owner. No workflow in this LOT can upload an artifact, access a provider secret, mint a provider OIDC credential, run a migration or deploy. The old Tân Đô runners and compatibility helpers remain only as regression references; the previous recipes are available in Git history at main revision `4a93f4875e80e813a17ee3cc9bcc0774d17e6272`. Do not reactivate them by copying a historical workflow.

For a personal repository, `ownerType: User` and `releaseActorId == ownerId` are required. For an organization, `ownerType: Organization` and a separate explicit human `releaseActorId` with current admin access must match the protected policy and OIDC claims; organization IDs cannot act as a person. The canonical Customer repo and actor remain fixed. Customer preflight never loads a per-NPP manifest; the CI aggregate still verifies selected jobs.

Instance authorized actor issue commands (exact SHA required): `/deploy production <sha>`, `/deploy web production <sha>`, `/apk publish admin <sha>`, `/turso inspect <sha>`. Customer Play uses an owner-only dispatch with `PUBLISH-CUSTOMER <sha>`, not an R2 command. Automatic PWA upload is disabled until its provider/compatibility checks are ported. This is one preflight per existing release path, not a new deployment process.

## Protected environment policy

Use environment names `fbmn-instance-production` and, in the canonical repo only, `fbmn-customer-play-production`. Require an existing custom deployment branch policy with only main; no PR/tag/wildcard. Store `FBMN_RELEASE_POLICY` as a non-secret **environment-scoped variable**, based on the blank schema in `config/release-policy.example.json`:

- schemaVersion = 1; environmentId = actual GitHub environment numeric ID.
- target = the complete reviewed instance manifest (or the shared platform manifest for Customer).
- inventory = independent reviewed non-secret provider target inventory, with exact values from the actual provider account and credential readback (not copied from the checkout to claim verification). Field schema: `inventory()` and `customer_inventory()` in `infra/instance/release_policy.py`.

The preflight reads this variable through GitHub's environment API and rejects missing/mismatched data. It never falls back to repo variables or accepts a target from user inputs. The job token is read-only but cannot read environment variables (the API requires `Environments: read`). Supply `FBMN_POLICY_READ_TOKEN` as a repository Actions secret containing a fine-grained read-only PAT limited to that repository and `Environments: read`, or an equivalently scoped GitHub App token supplied at runtime. Only the exact environment-variable GET uses it; the ordinary job token handles other GETs. Never grant write, provider access, or use a classic broad-scope PAT. No repo-variable fallback. Missing/denied credentials fail closed; confirm a real read and the token's scope before enabling deployment in LOT 05/07. No environment is created by this workflow. See [GitHub environment variable API permissions](https://docs.github.com/en/rest/actions/variables#get-an-environment-variable).

The actual repo numeric ID/owner type/owner ID/main, explicitly authorized human release actor's current admin permission, open release issue, exact latest green CI on main, merged PR and exact PR-head CI are independently read from GitHub. A stale run, alternate repo, newer failed run or incomplete job list cannot authorize a later release. The script outputs a non-secret plan and `productionAuthorized:false` even on success. This is policy validation, not a live provider attestation.

## Actual production prerequisites (LOT 05/06/07)

Read actual provider resource identities with independently scoped credentials, compare exact inventory with protected policy, and confirm credential scope through provider management metadata. Do not merely compare caller-supplied URLs. Confirm actual Prisma project/service/origin and Turso DB/connection scope; Neon issuer; account-specific Pages project, Worker names, private R2 bucket bindings and origin, no public bucket; Firebase project/app/package; Admin signer, and canonical Play listing/app-signing and upload certificate fingerprints (separate fields). Restrict OIDC to repo + owner + authorized human actor + instance-specific audience + exact main workflow/environment, fresh run, and permitted operation. Confirm actual provider binding before and after deploy; verify backup/restore before any risky write, exact source revision and compatibility/receipts before release. Do not distribute Customer signing or FCM service credentials to NPP clones. Activate only after Control pairing and the required LOT gates.

The application IDs remain `vn.fbmn.order` for the common Customer, `vn.fbmn.sales` for the first Admin (clones set unique Admin IDs), and `vn.fbmn.control` for Control. Real Play Console package availability, upload/app-signing fingerprints and credential permissions are unverified. No production target or signing material is invented.


### Customer confirmed-binding storage compatibility (Issue #62)

After a Customer build writes the authenticated v2 selection, every higher-version
recovery or forward rollback build must retain a v2-capable Android reader,
authenticated cleanup handling and explicit local recovery. Repackaging a
pre-v2 reader with a higher versionCode is not a compatible rollback. Never
treat a corrupted or interrupted reset as an empty selection. The recovery
action explicitly clears all Customer scoped local credentials (the old scope
may be unreadable), invalidates local notification state, and only then permits
a fresh invitation and login; it does not delete server-side business data.
Verify recovery on a real Customer device before publishing. An already
confirmed backend/issuer is not reassigned: retire or disable its original
endpoint if necessary, never transfer that HTTPS origin to another NPP.

### Temporary Customer APK handoff before Google Play (Issue #62)

Owner decision: use `/apk prepare customer-app <exact-main-sha>` on the open
master issue for temporary device acceptance, rather than publishing a new
Customer APK to R2. The existing workflow builds the Play-compatible release
APK using its even versionCode and the existing permanent app-signing identity
(not the upload key). The Customer signer Worker must authorize only the exact
first-attempt owner-command run in **prepare** mode, with the separate
prepare OIDC audience and candidate-bound signing request. Both encrypted
key replicas must already match; no key regeneration or repair in prepare.
The workflow verifies package, version, signature and digest and retains only
the signed APK and non-secret receipt as a seven-day GitHub Actions artifact.
No APK staging, manifest write or latest promotion in R2; prior public R2
downloads remain unchanged. Restore the existing Worker to serve/null
immediately after the run, without changing keys or bindings.
Actions artifact access follows repository permissions (public repository
artifacts are not confidential); download requires GitHub access and is a ZIP.
Use this temporary artifact for in-place real-device upgrade/recovery testing.
The subsequent Play AAB uses the separate upload signer and a higher
versionCode (43 for APK 42); retain the permanent app-signing certificate.
Do not reuse a distributed APK version for different code. Play publication
and real-device Play upgrade are not implied by this handoff.
