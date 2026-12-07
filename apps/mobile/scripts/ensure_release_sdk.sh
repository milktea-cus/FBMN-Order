#!/usr/bin/env bash
# Install exactly the SDK used by both production verification and real CI tests.
set -euo pipefail
: "${ANDROID_HOME:?ANDROID_HOME missing}"
tools="$ANDROID_HOME/build-tools/36.0.0"
platform="$ANDROID_HOME/platforms/android-36/android.jar"
if [[ -x "$tools/apksigner" && -x "$tools/aapt" && -x "$tools/zipalign" && -f "$platform" ]]; then
  echo "Pinned Android SDK 36.0.0 and platform 36 already installed"
  exit 0
fi
manager=""
if [[ -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]]; then
  manager="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
elif command -v sdkmanager >/dev/null 2>&1; then
  manager="$(command -v sdkmanager)"
elif [[ -d "$ANDROID_HOME/cmdline-tools" ]]; then
  manager="$(find "$ANDROID_HOME/cmdline-tools" -type f -name sdkmanager | sort -V | tail -1)"
fi
if [[ -z "$manager" || ! -x "$manager" ]]; then
  echo "Android SDK command-line tools unavailable; pinned SDK cannot be installed" >&2
  exit 1
fi
"$manager" --sdk_root="$ANDROID_HOME" 'build-tools;36.0.0' 'platforms;android-36'
test -x "$tools/apksigner" && test -x "$tools/aapt" && test -x "$tools/zipalign" && test -f "$platform"
echo "Pinned Android SDK 36.0.0 and platform 36 ready"
