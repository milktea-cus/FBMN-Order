# LOT 06E: Order provider inventory through its own repository

Canonical plan: Issue #2. Paired Control PR #11. This is a read-only correction, not production deployment.

Control's live run 48493631670 returned only fbmn-control / proj_efbzvt9xba8c7om7od49smet. The previous script wrongly required Order to be visible through that same repository's credential. This does not establish that Order is missing and does not justify requesting a broader or long-lived token.

The Order repository now has its own `FBMN provider inventory (read only)` workflow. It uses this repository's OIDC identity and the existing exact-owner/main guard. It reuses the reviewed shared inspector at immutable Control source commit d31b1980af165f49c7a2d19197ccbc4015a86ef5; that code derives fbmn-order only when both the canonical Order repository name and numeric ID match. The caller/source SHA in the report is the Order main commit; the shared code SHA is explicit in the workflow.

After both paired PRs are reviewed/merged with green exact-main CI, post `/inspect fbmn providers <exact Order main SHA>` as a new comment on Issue #2, or manually dispatch the workflow. The connected GitHub tools can post this command. The Control workflow runs independently under its own repository. No additional provider token, Firebase configuration or environment variable is requested. Existing Firebase inventory remains unchanged.

Only public project/branch/service IDs and environment variable names are emitted. Variables are not read as values, no application data is queried, no migrations or deployments are run, and `productionAuthorized` remains false. The first successful Order readback must establish its actual project/service IDs before deployment policy is filled. A passing CI test is not live provider acceptance.
