#!/usr/bin/env bash
set -euo pipefail

remote=${REMOTE:-origin}
windows=$(git rev-parse "$remote/feat/windows")
core=$(git rev-parse "$remote/feat/chat-core")
muse=$(git rev-parse "$remote/feat/muse-chat")
devin=$(git rev-parse "$remote/feat/devin-chat")
platform=$(git rev-parse "$remote/feat/provider-platform")
base=$(git merge-base "$remote/main" "$windows")
anchor=$(git merge-base "$windows" "$core")
echo "Verifying source branches against $base via shared README anchor $anchor"

test "$(git rev-parse "$anchor^")" = "$base"
test "$(git diff --name-only "$base" "$anchor")" = "README.md"
for ref in "$windows" "$core" "$muse" "$devin" "$platform"; do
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
check_readme "$platform" "feat/provider-platform"
test "$(git merge-base "$windows" "$core")" = "$anchor"
test "$(git merge-base "$windows" "$muse")" = "$anchor"
test "$(git merge-base "$windows" "$devin")" = "$anchor"
test "$(git merge-base "$muse" "$devin")" = "$core"
git merge-base --is-ancestor "$windows" "$platform"
git merge-base --is-ancestor "$core" "$platform"
test "$(git merge-base "$platform" "$muse")" = "$core"
test "$(git merge-base "$platform" "$devin")" = "$core"
git diff --exit-code "$windows" "$remote/release/windows" -- apps packages
git diff --exit-code "$base" "$remote/main" -- . ':(exclude)README.md' ':(exclude).github/workflows/build-upstream-windows.yml'

git show HEAD:QoL-Features/patches.md | awk '
  !/^- [^[:space:]]/ { print "Expected a QoL patch bullet at line " NR > "/dev/stderr"; exit 1 }
  END { if (!NR) exit 1 }
'

source_paths=(apps packages providers scripts/postinstall.ts package.json bun.lock ':(exclude)**/*.md')
export GIT_AUTHOR_NAME=composition GIT_COMMITTER_NAME=composition
export GIT_AUTHOR_EMAIL=composition@localhost GIT_COMMITTER_EMAIL=composition@localhost
merge_source() {
  local tree
  tree=$(git merge-tree --write-tree "$1" "$2") || { echo "$tree" >&2; return 1; }
  git commit-tree "$tree" -p "$1" -p "$2" -m "Verify composition"
}

# List future QoL feature branches in merge order and add their entries to the release inventory.
qol_patches=(
  feat/subagent-panel
  feat/muse-provider
  feat/devin-provider
  feat/agent-tooling
)
expected=$platform
git merge-base --is-ancestor "$platform" HEAD
for branch in "${qol_patches[@]}"; do
  patch=$(git rev-parse "$remote/$branch")
  git merge-base --is-ancestor "$patch" HEAD
  git diff --exit-code "$(git merge-base "$platform" "$patch")" "$patch" -- .github
  expected=$(merge_source "$expected" "$patch")
done
git diff --exit-code "$expected" HEAD -- "${source_paths[@]}"
git diff --exit-code "$expected" HEAD -- AGENTS.md docs/agent-tooling.md plugins/paradev providers
echo "Verified QoL provider platform and feature composition"

legacy_tree() {
  local pair
  pair=$(merge_source "$1" "$2") || return 1
  git merge-tree --write-tree "$pair" "$3"
}
legacy=$(legacy_tree "$windows" "$muse" "$devin")
reverse=$(legacy_tree "$windows" "$devin" "$muse")
windows_last=$(legacy_tree "$muse" "$devin" "$windows")
git diff --exit-code "$legacy" "$reverse" -- "${source_paths[@]}"
git diff --exit-code "$legacy" "$windows_last" -- "${source_paths[@]}"
echo "Verified independent Muse and Devin merge orders"
