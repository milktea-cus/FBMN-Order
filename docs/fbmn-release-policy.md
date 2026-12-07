# FBMN release policy — LOT 01

## Separation and safety boundary

The existing API, DB, PWA and Admin APK workflow files now run only a read-only preflight. There is one separate Customer Play preflight, restricted to the canonical FBMN-Order repository and owner. No workflow in this LOT can upload an artifact, access a provider secret, mint a provider OIDC credential, run a migration or deploy. The old Tân Đô runners and compatibility helpers remain only as regression references; the previous recipes are available in Git history at main revision `4a93f4875e80e813a17ee3cc9bcc0774d17e6272`. Do not reactivate them by copying a historical workflow.

Instance owner issue commands (exact SHA required): `/deploy production <sha>`, `/deploy web production <sha>`, `/apk publish admin <sha>`, `/turso inspect <sha>`. Customer Play uses an owner-only dispatch with `PUBLISH-CUSTOMER <sha>`, not an R2 command. Automatic PWA upload is disabled until its provider/compatibility checks are ported. This is one preflight per existing release path, not a new deployment process.

## Protected environment policy

Use environment names `fbmn-instance-production` and, in the canonical repo only, `fbmn-customer-play-production`. Require an existing custom deployment branch policy with only main; no PR/tag/wildcard. Store `FBMN_RELEASE_POLICY` as a non-secret **environment-scoped variable**, based on the blank schema in `config/release-policy.example.json`:

- schemaVersion = 1; environmentId = actual GitHub environment numeric ID.
- target = the complete reviewed instance manifest (or the shared platform manifest for Customer).
- inventory = independent reviewed non-secret provider target inventory, with exact values from the actual provider account and credential readback (not copied from the checkout to claim verification). Field schema: `inventory()` and `customer_inventory()` in `infra/instance/release_policy.py`.

The preflight reads this variable through GitHub's environment API and rejects missing/mismatched data. It never falls back to repo variables or accepts a target from user inputs. The existing job token is read-only; if the environment API is inaccessible the gate fails closed. Configure the provider/GitHub permissions only when real deployment is prepared in LOT 05/07. No environment is created by this workflow.

The actual repo numeric ID/owner/main, owner permission, open release issue, exact latest green CI on main, merged PR and exact PR-head CI are independently read from GitHub. A stale run, alternate repo, newer failed run or incomplete job list cannot authorize a later release. The script outputs a non-secret plan and `productionAuthorized:false` even on success. This is policy validation, not a live provider attestation.

## Actual production prerequisites (LOT 05/06/07)

Read actual provider resource identities with independently scoped credentials, compare exact inventory with protected policy, and confirm credential scope through provider management metadata. Do not merely compare caller-supplied URLs. Confirm actual Prisma project/service/origin and Turso DB/connection scope; Neon issuer; account-specific Pages project, Worker names, private R2 bucket bindings and origin, no public bucket; Firebase project/app/package; Admin signer, and canonical Play listing/app-signing and upload certificate fingerprints (separate fields). Restrict OIDC to repo + owner + instance-specific audience + exact main workflow/environment, fresh run, and permitted operation. Confirm actual provider binding before and after deploy; verify backup/restore before any risky write, exact source revision and compatibility/receipts before release. Do not distribute Customer signing or FCM service credentials to NPP clones. Activate only after Control pairing and the required LOT gates.

The application IDs remain `vn.fbmn.order` for the common Customer, `vn.fbmn.sales` for the first Admin (clones set unique Admin IDs), and `vn.fbmn.control` for Control. Real Play Console package availability, upload/app-signing fingerprints and credential permissions are unverified. No production target or signing material is invented.
