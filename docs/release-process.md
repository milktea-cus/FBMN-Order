# Tân Đô — current production release process (owner decision, 2026-12-05)

This is the current process; it supersedes conflicting historic LOT release instructions.
**PR → affected CI green + review → owner decision to merge → main CI green → production.**
CodeRabbit and Codex are advisory during PR review, not production authorization.
The owner decides whether findings require correction; accepted non-blocking
findings do not start another fix cycle. Deployment verifies the actual merged
PR, authorized actor and exact-current-main CI, not any review provider's
approval, check, comments, receipts or availability.
No preview deployments. Stable CI result: `ci-result`. Only the path-based
scope and final result run for every change; uncertain/shared inputs run all
affected builds. Main CI additionally covers changes since the last green main
CI (including failed or cancelled intermediate pushes); missing or non-ancestral
baseline requires full CI. Web-only and release-policy-only changes do not
build APKs unless earlier untested Android changes require them.
Backend-only changes do not build mobile unless an earlier affected mobile
change still needs testing or an earlier Customer PWA change is awaiting publication. On main, carry web CI forward when the latest
actual successful Pages smoke proof is missing or differs in web inputs.
A newer failed, cancelled, unfinished or otherwise uncertain publication
invalidates the older baseline: it may have activated without passing smoke.
Only demonstrably skipped uploads can be ignored. A later non-web commit
must not strand an unpublished web change or a compatible forward revert.
An unavailable proof lookup conservatively selects web only, not unrelated
Android builds.
Independent Android flavors may run in parallel. Do not skip failures in selected jobs.

| Product | Production destination | Release |
| --- | --- | --- |
| API | existing Prisma Compute + Turso | owner `/deploy production <main SHA>` on Issue #1 when runtime changed or explicit maintenance |
| Customer PWA | existing Cloudflare Pages tando-web | auto after owner main push CI with customer-web success; owner `/deploy web production <main SHA>` for recovery |
| Customer Android (Order) | existing private R2 updater until Play production is approved | owner `/apk publish customer <main SHA>`: signed APK; manual `publish`, `customer`, `distribution=play` for signed AAB and receipt |
| Admin Android (Sales) | existing private R2 updater | owner `/apk publish admin <main SHA>`: signed APK, existing immutable manifest/promotion/readback |

Continue Customer APK updates through the existing R2 channel while Google Play
closed testing is incomplete. Generate Play AABs separately for testing; do not
switch customers to Play before owner confirmation of production eligibility.
No Admin Play listing,
no Admin PWA. Use the existing package IDs vn.tando.order and vn.tando.sales,
same signing certificates, monotonic version codes. Before Play publication
verify the existing Play app-signing/upload certificates and actual highest
versionCode. Google approval and submission are not implied by AAB generation.
Retain existing owner-authorized OIDC workflows for API and signed Android
publishing; do not create new secrets or change Worker signing policy.

Client releases use the actual healthy live API revision and a successful
production proof for that revision. A client-only commit can reuse it when
all Backend and Compute runtime inputs are byte-identical. If those inputs
changed, deploy Backend first. APK releases reuse only the latest actual
Turso maintenance attempt's successful schema proof, with an identical
migration/schema tree; later failed, unfinished or mismatched attempts block
reuse. Unadmitted events (queued comments, skipped or rejected gates) do not
count; an admitted or observed database attempt without proof blocks reuse,
including failed reruns. After any
out-of-band database restore, obtain fresh read-only schema verification
before authorizing an Android release: historical receipts cannot prove an
external restore. Do not reapply migrations for UI changes. DB mutations
still need explicit reviewed backup and maintenance command. Web and signed
Android production share the API/Turso production queue (preserve pending
operations with `queue: max`; unrelated or non-owner API/Turso comments stay
outside that queue). APK checks schema and live API after entering the queue,
so a preceding migration can finish before verification. The read-only Android
Worker verify dispatch has a separate queue; bootstrap and publication
remain in the shared production queue, but the read-only preflight rejects
disabled or conflicting operation flags before entering it. It reads the existing
production environment variables without a deployment record or signing OIDC.
Actual release still rechecks the flags. Web reauthorizes
before upload in a separate step so
the refreshed verified API revision reaches the project check. Automatic
publication and manual recovery both require a merged PR and exact-current-main
CI; no bot review or approval is queried at deployment. Automatic publication
requires the existing production edge's authenticated ready proof
before upload; if the old edge is broken, use the explicit owner recovery
command and require the authorized push state in post-upload smoke. No
automatic paused publication. Verify exact static bytes, auth and push proof.
Production-only Pages activation necessarily precedes live smoke. If smoke fails,
the publication receipt is withheld; immediately inspect the failed run and
recover via an exact-current-main reviewed forward release. Do not automatically
roll back to an older deployment: the IndexedDB generation/claim safety rule
in AGENTS.md prohibits restoring incompatible pre-11C assets. This is the
intentional owner-approved automatic production path, not a preview or a
guarantee that the old site is still live after a failed smoke. Keep existing API
contract, secrets, data, SKU stage/activation receipts and signing unchanged.

This first transition also repairs the already-merged PWA release; a change
to its production workflow selects customer-web CI and triggers the automatic
production attempt. If auto-release is blocked by changed Backend runtime or
provider authorization, use the appropriate owner command after resolving it.
