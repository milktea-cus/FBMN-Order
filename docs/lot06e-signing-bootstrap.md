# LOT 06E — durable Android signing identities

The existing Control signing pattern was reused for the independent Admin, shared Customer upload and permanent Customer app-signing keys. Each role has its own private primary and backup R2 buckets, account-managed wrapping secret, pinned identity and OIDC audience. The Customer upload key is not the permanent Customer app-signing key. All three identities have already been commissioned for FBMN-Order; do not regenerate them.

## Exact-run policy migration and activation

Use the reviewed modules under `infra/apk-release/signing/` and the role from `signing-contract.json`. Preserve both existing encrypted records, bucket markers and the exact `SIGNER_WRAP_KEY` Secret Store binding. Never delete or replace a signer to migrate a policy. Existing Workers using the earlier policy schema must receive the updated modules and the updated policy together when migrated; an old policy without `authorizedRunId` is invalid with the new modules. Leave existing live Sales downloads available by using serve mode with its stable route enabled. Never enable preview routes.

`FBMN_SIGNER_POLICY` contains the exact target fields, schemaVersion, accountId, repository, environment, channel, sourceSha, mode, and authorizedRunId. For any active mode (bootstrap, prepare or publish), the release operator must independently verify the exact owner issue command and corresponding GitHub workflow run metadata (repository, workflow, main SHA, first attempt, issue_comment event and actor). Set authorizedRunId to that exact run ID as a decimal string, not a job ID. Do not select a run merely because it shares the SHA. Start the owner-authorized command against reviewed green main, then configure the matching Worker for that run. If authorization cannot be verified, leave the signer disabled or serving only. For serve or disabled, authorizedRunId must be JSON null; switch mode and clear the run ID in the same update. Verify deployed bindings and policy readback. Never enable an active mode for another channel's run.

## Existing signer recovery

Admin and Customer upload bootstrap were originally owner commands `/apk bootstrap admin SHA` and `/apk bootstrap customer-upload SHA`. The historical bootstrap operation creates only when both records and latest are absent, recovers a single interrupted copy, and verifies the restored certificate in CI. It is not an update procedure for commissioned identities.

Customer app-signing has already been initialized and pinned. Its bootstrap mode is permanently rejected by the updated Worker. During an exact authorized Customer publication, readiness can restore a missing replica from the authenticated surviving envelope matching the pinned certificate. Reject both missing records, conflicting envelopes or a mismatched signer. Do not regenerate, overwrite or return the key in readiness. After preparation set disabled with authorizedRunId null and close the stable route; after APK publication use serve with authorizedRunId null and stable downloads enabled. Keep both encrypted copies and the matching wrapping secret recoverable. Never log or download private signer values outside the protected temporary signing job.

Signing alone does not enable NPP business, publish an APK or enable Play. See [real Android release](lot06e-real-android-release.md).

### Temporary Customer APK handoff (Issue #62)
For the existing Customer app signer only, `prepare` now authorizes the
candidate-scoped GET signing operation with a separate prepare audience and
exact run ID. Both existing replicas must verify; no bootstrap or repair.
It cannot stage APKs or promote manifests. Existing public R2 downloads
continue during prepare; restore serve/null after the run. The signed APK
and receipt are retained by GitHub Actions for seven days, not uploaded to R2.
Admin and Customer upload modes, keys and bindings remain unchanged.
