# Production recovery and compact mobile UI — 0.1.10+11

Refs #1, #56, #63 and PR #65. Admin 0.1.9+10 has already been published; immutable signed APK objects must not be overwritten. Customer 0.1.9+10 was cancelled before publication. Use a new version code for both channels so the Admin UI fix is also delivered. Preserve signing identities, native updater verification, LOT 11A and its closed browser-auth contract.

- Revalidate exact-main CI and API/schema receipts after the production queue.
- CRM cards keep one-line name, phone/account state, monthly sales and one contact-action row. Full customer code, cumulative sales and last purchase stay in the detail screen. Heights are consistent at each text scale; do not cut accessibility font scaling.
- APK update checks/offers/results use a bounded overlay above an unchanged login or authenticated shell. Optional offers can be deferred, status results dismissed, mandatory update remains blocking. Downloads/install still require explicit actions.
- Customer background artwork appears only in login mode; authenticated Customer uses a solid surface, including navigation and app bar. Admin glass styling is unchanged.
- Regression tests cover CI/receipt rechecks, compact cards with long identifiers and text scaling, update geometry, status dismissal and login-only artwork. Physical Android update/FCM/UI acceptance is still required. No live database changes or web publication in this PR.

Review follow-up: a manual check may be dismissed while native work continues; a returned optional offer stays dismissed, while a validated mandatory offer still blocks. Bound native checks to 40 seconds and ignore replies after timeout. Optional offers can also be hidden during download/install without cancelling native work. Tests cover dismissing retry errors, pending checks, mandatory offers and late replies after timeout.

A Dart check deadline preserves a previously validated mandatory offer, including retry controls; a late reply cannot clear it. A subsequent fresh check reconciles the policy. Existing handling of completed native errors is unchanged. Added regression coverage.
