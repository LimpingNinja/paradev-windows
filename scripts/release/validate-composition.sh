#!/usr/bin/env bash
set -euo pipefail

remote=${REMOTE:-origin}
windows=$(git rev-parse "$remote/feat/windows")
core=$(git rev-parse "$remote/feat/chat-core")
muse=$(git rev-parse "$remote/feat/muse-chat")
devin=$(git rev-parse "$remote/feat/devin-chat")
base=$(git merge-base "$remote/main" "$windows")
echo "Verifying source branches against $base"

for ref in "$windows" "$core" "$muse" "$devin"; do
  git merge-base --is-ancestor "$base" "$ref"
  git diff --exit-code "$base" "$ref" -- .github README.md
done
test "$(git merge-base "$windows" "$core")" = "$base"
test "$(git merge-base "$windows" "$muse")" = "$base"
test "$(git merge-base "$windows" "$devin")" = "$base"
test "$(git merge-base "$muse" "$devin")" = "$core"
git diff --exit-code "$windows" "$remote/release/windows" -- apps packages
git diff --exit-code "$base" "$remote/main" -- . ':(exclude)README.md' ':(exclude).github/workflows/build-upstream-windows.yml'

# Give merge-tree a real two-parent commit for the second merge without touching the checkout.
export GIT_AUTHOR_NAME=composition GIT_COMMITTER_NAME=composition
export GIT_AUTHOR_EMAIL=composition@localhost GIT_COMMITTER_EMAIL=composition@localhost
compose() {
  local first=$1 second=$2 third=$3 pair commit tree
  pair=$(git merge-tree --write-tree "$first" "$second")
  commit=$(git commit-tree "$pair" -p "$first" -p "$second" -m "Verify composition")
  tree=$(git merge-tree --write-tree "$commit" "$third")
  git diff --exit-code HEAD "$tree" -- apps packages scripts/postinstall.ts package.json bun.lock
  echo "Verified $first + $second + $third"
}
compose "$windows" "$muse" "$devin"
compose "$windows" "$devin" "$muse"
compose "$muse" "$devin" "$windows"
