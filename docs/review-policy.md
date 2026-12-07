# Review policy — owner decision, 2026-12-05

- Keep CodeRabbit automatic PR review and optional Codex review. Reviews are advisory; they do not grant deployment authority.
- Require green exact-head PR CI. Review findings for real correctness, security, business and release risks. The repository owner decides whether to fix or accept findings and authorizes merge. Do not chase trivial findings or request another review solely for a bot approval.
- After merge, green exact-main CI and the existing authorized production command or automatic owner PWA path are sufficient to proceed to the existing product-specific safety checks. The production gate never queries CodeRabbit or Codex, their verdicts, receipts, comments, or configuration.
- Preserve existing production actor authorization, exact-main/merged-PR validation, live API compatibility, schema verification, migration/backup requirements, signed APK identity, immutable release manifests and production smoke checks. No preview deployments or automatic agent fixes. No fabricated review or CI evidence.
