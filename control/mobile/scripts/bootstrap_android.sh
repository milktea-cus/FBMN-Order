#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
flutter create --platforms=android --org vn.fbmn --project-name control --no-pub "$tmp/control"
mkdir -p android
cp -R "$tmp/control/android/." android/
cp -R android_source/. android/
echo "Independent FBMN Control Android scaffold ready"
