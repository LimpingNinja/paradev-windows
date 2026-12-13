#!/usr/bin/env bash
set -euo pipefail

remote=${REMOTE:-origin}
windows=$(git rev-parse "$remote/feat/windows")
core=$(git rev-parse "$remote/feat/chat-core")
muse=$(git rev-parse "$remote/feat/muse-chat")
devin=$(git rev-parse "$remote/feat/devin-chat")
base=$(git merge-base "$remote/main" "$windows")
anchor=$(git merge-base "$windows" "$core")
echo "Verifying source branches against $base via shared README anchor $anchor"

test "$(git rev-parse "$anchor^")" = "$base"
test "$(git diff --name-only "$base" "$anchor")" = "README.md"
for ref in "$windows" "$core" "$muse" "$devin"; do
  git merge-base --is-ancestor "$base" "$ref"
  git diff --exit-code "$base" "$ref" -- .github
done
upstream_readme_size=$(git cat-file -s "$base:README.md")
check_readme() {
  local ref=$1 branch=$2
  test "$(git show "$ref:README.md" | sed -n '1p')" = "> [!CAUTION]"
  git show "$ref:README.md" | awk -v name="$branch" 'NR <= 20 && index($0, name) { found = 1 } END { exit !found }'
  cmp <(git show "$ref:README.md" | tail -c "$upstream_readme_size") <(git show "$base:README.md")
}
check_readme "$windows" "feat/windows"
check_readme "$core" "feat/chat-core"
check_readme "$muse" "feat/muse-chat"
check_readme "$devin" "feat/devin-chat"
test "$(git merge-base "$windows" "$core")" = "$anchor"
test "$(git merge-base "$windows" "$muse")" = "$anchor"
test "$(git merge-base "$windows" "$devin")" = "$anchor"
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
