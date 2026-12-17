#!/usr/bin/env bash
# Copies the kit into another version of the inbox, byte for byte:
#   scripts/export-kit.sh <target>/kit
# The copy is the committed kit/ of HEAD: the contract, the demo data, the
# vectors, the iSnap scope, the built UI (kit/ui), the conformance suite
# (kit/conformance, never its node_modules, test-results or
# playwright-report) and the README kit (kit/readme). git archive copies
# tracked files only; the excludes below keep the suite's local folders out
# even if one were committed by mistake. It adds KIT_VERSION (the commit) and
# SHA256SUMS (every other file, sorted by path). HEAD must be clean and
# pushed, so KIT_VERSION names a commit anyone can read. The output depends
# only on the commit.
set -euo pipefail

if [ $# -ne 1 ] || [ -z "$1" ]; then
  echo "usage: scripts/export-kit.sh <target>/kit" >&2
  exit 2
fi
target=$1
root=$(git rev-parse --show-toplevel)
cd "$root"

if [ -n "$(git status --porcelain)" ]; then
  echo "export-kit: the working tree is not clean; commit and push first." >&2
  exit 1
fi
git fetch --quiet origin main
if ! git merge-base --is-ancestor HEAD origin/main; then
  echo "export-kit: HEAD is not on origin/main; push it first." >&2
  exit 1
fi
commit=$(git rev-parse HEAD)

# Replace only an empty folder or an earlier kit copy.
if [ -e "$target" ]; then
  if [ -n "$(ls -A "$target")" ] && [ ! -f "$target/KIT_VERSION" ]; then
    echo "export-kit: $target exists and is not a kit copy (no KIT_VERSION); not touching it." >&2
    exit 1
  fi
  rm -rf "$target"
fi
mkdir -p "$target"

git archive --format=tar "$commit" -- kit \
  ':(exclude,glob)kit/conformance/node_modules/**' \
  ':(exclude,glob)kit/conformance/test-results/**' \
  ':(exclude,glob)kit/conformance/playwright-report/**' \
  | tar -x -C "$target" --strip-components=1
rm -f "$target/KIT_VERSION" "$target/SHA256SUMS"
for f in PORTING.md ui/index.html ui/THIRD_PARTY_LICENSES.txt conformance/run.mjs conformance/package-lock.json readme/TEMPLATE.md; do
  if [ ! -f "$target/$f" ]; then
    echo "export-kit: kit/$f is missing at $commit; not a complete kit." >&2
    rm -rf "$target"
    exit 1
  fi
done
printf '%s\n' "$commit" > "$target/KIT_VERSION"
(
  cd "$target"
  find . -type f ! -path ./SHA256SUMS -print | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r f; do
    shasum -a 256 "$f"
  done > SHA256SUMS
)
echo "export-kit: wrote $(wc -l < "$target/SHA256SUMS" | tr -d ' ') files and SHA256SUMS to $target (kit $commit)."
