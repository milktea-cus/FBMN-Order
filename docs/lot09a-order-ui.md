# LOT 09A — Compact orders, reports and sharing

Checklist #43; task #44. Production baseline 0.1.7+8.

- Admin orders toolbar: query/status, new-order shortcut/create in two rows
  at normal phone text sizes; large text stacks instead of clipping.
- Sales: same compact filter layout, one summary, optional reconciliation
  details, divider-separated rows, pagination only if needed. Backend no
  longer manufactures empty TIME buckets before sorting/pagination.
  Actual zero-priced completed orders still appear. Existing clients also
  see populated buckets; response shape, totals, filters, UTC+7 windows,
  BigInt reconciliation and pagination contract are unchanged.
- Customer shares an authorized order snapshot from list/detail. Text goes
  to clipboard; PNG uses the existing Android chooser/bounded private cache.
  PDF remains Admin-only (Dart and Android package boundary). Long PNGs
  exceeding the existing bitmap limit can be copied as text; no automatic
  send, external upload or new permission.
- Space adjacent input fields, expand dropdowns, remove duplicate headings,
  V1 placeholder and redundant instructional copy. Keep errors, privacy,
  irreversible action and business-rule messages; retain offline QA watermark.
  Home marketing content follows 09B–D.
- No schema, environment, dependency, version or signing identity change.
  Plan one production release after 09D; owner may request earlier release.

Tests: sparse month/range/year, zero-priced order, filtered pagination,
reconciliation, customer list/detail sharing, Android format boundary and
320/360dp + 1.8x text layout. CI and Codex remain pending; real device
visual, keyboard, Zalo chooser and signed updater acceptance are pending.
