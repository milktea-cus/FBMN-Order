# LOT 01 — iPhone PWA authentication keyboard

Flutter 3.35.7's embedded view keeps its prior physical size on mobile text editing and CustomElementDimensionsProvider reports zero keyboard insets. Merely shortening the HTML host can still leave the Flutter form behind the keyboard. The existing shell now measures the VisualViewport intersection with the Flutter host (including Safari panning and shell notices) and supplies only geometry to AuthGate. The signed-out form fits and scrolls within those bounds, compacts its branding on small visible heights and attempts to keep the focused input visible. No global canvas resize, viewport zoom restrictions, auth/session/network changes, or authenticated-page layout changes. Native layout keeps normal Flutter insets; unsupported browser shells retain the current fallback.

Node tests cover viewport shrink, pan, zoom, restoration and listener cleanup. Browser widget regression uses a 320px screen with a simulated keyboard while the Flutter size stays unchanged; verifies password, signup controls and restoration. Real iPhone Safari and installed PWA acceptance still required after the four-LOT production release.

Part of the owner's four-LOT release batch; do not publish APK or PWA until LOT 01–04 are complete.
