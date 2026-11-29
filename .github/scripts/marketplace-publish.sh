#!/usr/bin/env bash
# Publishes a version's three .vsix to the VS Code Marketplace one target at a time, each one waited
# for until it is listed (validated) before the next goes; a target that does not show up is sent
# once more. Fails unless all three are listed at the end. A target already there is skipped.
# Usage: marketplace-publish.sh <version> <folder with anysola-code-vscode-<target>.vsix>
set -euo pipefail
version=$1 dir=$2
here=$(dirname "$0")
targets=(linux-arm64 linux-x64 win32-x64)
for t in "${targets[@]}"; do
  test -f "$dir/anysola-code-vscode-$t.vsix"
done
for t in "${targets[@]}"; do
  vsix="$dir/anysola-code-vscode-$t.vsix"
  npx --yes @vscode/vsce@4.1.1 publish --skip-duplicate --packagePath "$vsix"
  if ! bash "$here/marketplace-wait.sh" "$version" 15 "$t"; then
    echo "::warning::$t is not listed; sending it once more"
    npx --yes @vscode/vsce@4.1.1 publish --skip-duplicate --packagePath "$vsix"
    bash "$here/marketplace-wait.sh" "$version" 15 "$t"
  fi
done
bash "$here/marketplace-wait.sh" "$version" 1 "${targets[@]}"
