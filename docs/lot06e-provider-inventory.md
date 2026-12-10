# LOT 06E: Order provider inventory through its own repository

Canonical plan: Issue #2. Paired Control PR #11. This is a read-only correction, not production deployment.

Control's live run 48493631670 returned only fbmn-control / proj_efbzvt9xba8c7om7od49smet. The previous script wrongly required Order to be visible through that same repository's credential. This does not establish that Order is missing and does not justify requesting a broader or long-lived token.

The Order repository now has its own `FBMN provider inventory (read only)` workflow. It uses this repository's OIDC identity and the existing exact-owner/main guard. It reuses the reviewed shared inspector at immutable Control source commit d31b1980af165f49c7a2d19197ccbc4015a86ef5; that code derives fbmn-order only when both the canonical Order repository name and numeric ID match. The caller/source SHA in the report is the Order main commit; the shared code SHA is explicit in the workflow.

After both paired PRs are reviewed/merged with green exact-main CI, post `/inspect fbmn providers <exact Order main SHA>` as a new comment on Issue #2, or manually dispatch the workflow. The connected GitHub tools can post this command. The Control workflow runs independently under its own repository. No additional provider token, Firebase configuration or environment variable is requested. Existing Firebase inventory remains unchanged.

Only public project/branch/service IDs and environment variable names are emitted. Variables are not read as values, no application data is queried, no migrations or deployments are run, and `productionAuthorized` remains false. The first successful Order readback must establish its actual project/service IDs before deployment policy is filled. A passing CI test is not live provider acceptance.

## Verified public metadata (2026-12-10)

Order inventory [48495507341](https://github.com/milktea-cus/FBMN-Order/actions/runs/48495507341) identified project `proj_ljz0slruw02mndemnp92loz2` in workspace `www1zvqhcflbnjgrtfvr7yrz`. Store the bare project ID in the locked instance manifest, not the workspace ID. No production service or origin was returned. Firebase client inventory [48488079995](https://github.com/milktea-cus/FBMN-Order/actions/runs/48488079995) confirmed the configured package/project/app IDs for the separate Customer and Admin apps; record only those public IDs. This is GitHub configuration readback, not live Firebase IAM/FCM acceptance. Signer, origin, service ID and release enablement remain unfilled/disabled pending independent verification. No credential copies, database initialization, backup claims, or release authorization.

## Prepare the production API service identity

Paired with Control PR #12. After exact main CI is green, the owner can post `/prepare fbmn api-service <exact Order main SHA>` on open Issue #2. This invokes the immutable shared service-registration code at Control revision `cf98cde7338ca29b6f68a8f7c1dd8a4afb7c0c2c` with the Order repo's own OIDC context, not Control credentials. It validates the exact Order project and production main branch ID, checks existing services, and registers only the project-named API service if absent, then reads it back. This is a provider metadata mutation, not a deployment. No preview, migration, secret reads, Firebase sends or production unlock. A service ID with null live URL/version is not a running API. Any ambiguous create must be inspected before retry. Actual DB access and recovery, live runtime and release remain pending. Prisma environment variable listing exposes names only; do not copy runtime secrets to CI.
