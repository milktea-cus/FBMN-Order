#!/usr/bin/env bash
# Official Google bundletool pinned to an immutable SHA-256; never use latest.
set -euo pipefail
: "${RUNNER_TEMP:?RUNNER_TEMP required}"
path="$RUNNER_TEMP/tando-bundletool-1.18.2.jar"
curl --fail --silent --show-error --location --retry 3 --proto '=https' --proto-redir '=https' \
  https://github.com/google/bundletool/releases/download/1.18.2/bundletool-all-1.18.2.jar -o "$path"
printf '%s  %s\n' '378b5434cd1378bef6b2bc527b8c7f0ff2584b273830335bce54d6d0813c8584' "$path" | sha256sum -c -
echo "TANDO_BUNDLETOOL=$path" >> "${GITHUB_ENV:?GITHUB_ENV required}"
