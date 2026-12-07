# LOT 08E — Compact UI/UX

Owner feedback from LOT 08A: related fields should share a row; customer
previews should be readable and professional; catalog actions share one
row; settings should scale as additional options are introduced.

- Shared compact pair, labeled summary/card and catalog toolbar.
  Fields stack at narrow widths or large text scales; actions keep equal
  horizontal slots and wrap their internal text/icon, with full tooltips.
- Customer account: identity card, labeled profile/invoice/address previews,
  modal edits, address overflow menu, location indication and existing GPS/
  delete confirmation. No concatenated unlabelled fields. Long address
  previews are capped, full value in editor. No API changes.
- Catalog: Thêm SP / Thêm DM / Nhập file in one row; selected group edit
  next to filter; product unit/price, group name/order, attribute/variant
  fields paired. Existing nested group creation, immutable SKU and price
  validation remain. Manual customer phone/Zalo paired.
- Admin CRM: separate status, ID/contact, last purchase, monthly/lifetime
  figures; retain contact/directions and detail navigation.
- Admin settings: compact sections, support number preview + modal editor,
  cancel/error retains draft and successful save updates preview; update and
  logout moved from top bar into settings, notifications stay in top bar.
- Material 3 colors remain per flavor, compact outlined input theme,
  lower navigation height. No new dependency/schema/permission; unchanged
  session/cache and updater contracts. Version 0.1.7+8 both flavors.

CI regression tests at phone width 320/360 and increased text scale,
modal cancel/failure/save, prior catalog nested group and session tests.
Visual device verification not yet performed: install production signed
build after final release gates; verify actual keyboard, text scale, font,
scroll, popup, GPS, FCM, login resume, updater and order workflows on
both Android apps. No preview deployment. No migration; production
read-only schema proof still required before release.
