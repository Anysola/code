#!/usr/bin/env bash
# Usage: scripts/package.sh <vsce-target> <host-binary-path>
#   target: linux-x64 | linux-arm64 | win32-x64
# Builds the chat panel and the extension, puts the host binary in bin/, optionally stamps the
# version (ANYSOLA_VERSION, e.g. 1.7.0 from the tag), and writes anysola-code-<target>-<version>.vsix.
set -euo pipefail

target="${1:?vsce target (linux-x64, linux-arm64, win32-x64)}"
binary="${2:?path to the anysola-code-host binary}"
[ -f "$binary" ] || { echo "no such file: $binary" >&2; exit 1; }
# Absolute before the cd below: a path relative to the caller's folder would miss.
binary="$(cd "$(dirname "$binary")" && pwd)/$(basename "$binary")"

cd "$(dirname "$0")/.."
name=anysola-code-host
case "$target" in win32-*) name="$name.exe" ;; esac

# The panel has its own npm dependencies (it takes types and token helpers from desktop/src as source, no packages).
[ -d ../panel/node_modules ] || (cd ../panel && npm ci)
[ -d node_modules ] || npm ci
npm run build

# The Marketplace shows the changelog from the package root; the repo keeps one for the whole product.
cp ../../CHANGELOG.md CHANGELOG.md

rm -rf bin
mkdir bin
cp "$binary" "bin/$name"
chmod +x "bin/$name"

if [ -n "${ANYSOLA_VERSION:-}" ]; then
  # The version is the tag's; package.json and its lock are restored afterwards so the tree stays at 0.0.0.
  cp package.json package.json.orig
  cp package-lock.json package-lock.json.orig
  trap 'mv -f package.json.orig package.json; mv -f package-lock.json.orig package-lock.json' EXIT
  npm version "$ANYSOLA_VERSION" --no-git-tag-version --allow-same-version >/dev/null
fi

# README images and links live in the repo (readme/ is not packaged): vsce would point them at the repo root, so say
# where this folder is, at the tag being packaged when there is one.
ref="${ANYSOLA_VERSION:+v$ANYSOLA_VERSION}"
base="https://github.com/Anysola/code/raw/${ref:-HEAD}/vscode/extension"
npx vsce package --target "$target" --no-dependencies --baseImagesUrl "$base" --baseContentUrl "https://github.com/Anysola/code/blob/${ref:-HEAD}/vscode/extension"
