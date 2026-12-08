#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Generate SDK-owned files in an isolated temporary project.
flutter create --platforms=android --org vn.tando --project-name tando --no-pub "$tmp/tando"
mkdir -p android
cp -R "$tmp/tando/android/." android/
cp -R android_source/. android/
# Keep the direct APK scaffold as the default. The Play build replaces
# native self-update code at build time, rather than trusting an installer flag.
rm -f android/app/tando-play-build
case "${1:-}" in
  "") ;;
  --play)
    cp -R android_play_source/. android/
    rm -f android/app/src/main/kotlin/vn/tando/tando/UpdateContract.kt \
      android/app/src/test/kotlin/vn/tando/tando/UpdateContractTest.kt \
      android/app/src/main/res/xml/tando_update_paths.xml \
      android/app/src/admin/AndroidManifest.xml
    touch android/app/tando-play-build
    ;;
  *) echo "Unknown Android distribution" >&2; exit 1 ;;
esac
echo "Android scaffold ready (edit checked-in android_source, not generated android)."
