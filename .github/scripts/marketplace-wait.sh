#!/usr/bin/env bash
# Waits until every target of a version is listed (validated) on the VS Code Marketplace, or fails.
# "Published" from vsce only means an upload was taken: on 1.8.0 two of the three targets, sent while
# the new extension's first version was still validating, never showed up and nothing said so.
# Usage: marketplace-wait.sh <version> <minutes> <target>...
set -euo pipefail
version=$1 minutes=$2
shift 2
end=$(( $(date +%s) + minutes * 60 ))
while :; do
  listed=$(curl -sf -X POST 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery' \
    -H 'Content-Type: application/json' -H 'Accept: application/json;api-version=7.2-preview.1' \
    -d '{"filters":[{"criteria":[{"filterType":7,"value":"anysola.anysola-code"}]}],"flags":1}' \
    | jq -r --arg v "$version" '.results[0].extensions[0].versions[] | select(.version == $v) | .targetPlatform' || true)
  missing=()
  for t in "$@"; do grep -qx "$t" <<<"$listed" || missing+=("$t"); done
  if [ ${#missing[@]} -eq 0 ]; then
    echo "Marketplace lists $version for: $*"
    exit 0
  fi
  if [ "$(date +%s)" -ge "$end" ]; then
    echo "::error::After ${minutes} min the Marketplace still does not list $version for: ${missing[*]}"
    exit 1
  fi
  echo "waiting for: ${missing[*]}"
  sleep 30
done
