# LOT 02 — Native Android updater

Production-only origin: https://tando-apk-release.tando-release-vn.workers.dev.
Shared Flutter surface, platform-specific Kotlin MethodChannel; both package IDs
derive their release channel from the installed application ID, never user input.
Web (including Safari on iOS) does not expose or call the APK updater.

- Launch/resume check and manual app-bar action. Optional releases can be deferred;
  a validated required release blocks business UI while shown. A failed fresh
  metadata check does not lock an otherwise usable app. No silent download/install.
- HTTPS pinned origin, no redirects, strict schema/channel/package/code/minimum,
  exact relative download path and logical object key, 100 MiB limit, match installed
  single signing certificate. No rollback or cross-channel package.
- Private app cache, partial files keyed by version and SHA-256, bounded stream,
  strong ETag + If-Range, exact 206 Content-Range/length. A full 200 restarts instead
  of appending; 404/416 or changed manifest triggers refresh. A retry may resume.
- Hash, byte length, archive package, version and signer checked before marking ready,
  checked again immediately before installer; explicit install button, Android
  install-unknown-apps Settings when necessary, separate tap after permission,
  non-exported FileProvider read grant, system installer confirmation.
- No delete/uninstall of the installed app, no session/draft modification. Cache can
  be evicted, and Android may stop background work. Retry when foregrounded.
- Tests: Flutter fake-client widget checks, Kotlin pure contract checks per flavor;
  actual signed APK vN→vN+1, valid/invalid signatures, network interruption, storage,
  permission denied/return, cancel installation and required-policy behavior on
  physical Android are LOT 08 acceptance. Debug CI artifacts are not releases.
- LOT 01 signing/backup and production smoke must be completed before LOT 02
  is marked complete. No APK is published in this PR. Both channels must pass
  signed physical-device upgrade QA before V1.

