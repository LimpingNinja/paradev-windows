#!/usr/bin/env bash
set -euo pipefail

remote=${REMOTE:-origin}
windows=$(git rev-parse "$remote/feat/windows")
core=$(git rev-parse "$remote/feat/chat-core")
muse=$(git rev-parse "$remote/feat/muse-chat")
devin=$(git rev-parse "$remote/feat/devin-chat")
platform=$(git rev-parse "$remote/feat/provider-platform")
release=$(git rev-parse "$remote/release/windows")
legacy_windows=09380ed83fb6e26393fc0ecee861160b707a0483
base=$(git merge-base "$remote/main" "$legacy_windows")
anchor=$(git merge-base "$legacy_windows" "$core")
port_base=$(git show "$release:.github/workflows/build-windows.yml" | awk '$1 == "WINDOWS_PORT_BASE:" { print $2 }')
[[ "$port_base" =~ ^[0-9a-f]{40}$ ]]
git merge-base --is-ancestor 92f622bd186137bd508bb585024fadff536f0200 "$port_base"
git merge-base --is-ancestor "$port_base" "$release"
git merge-base --is-ancestor "$legacy_windows" "$windows"
test "$(git merge-base "$legacy_windows" "$port_base")" = "$base"
echo "Verifying Windows and platform against $port_base and legacy branches against $base"

test "$(git rev-parse "$anchor^")" = "$base"
test "$(git diff --name-only "$base" "$anchor")" = "README.md"
check_source() {
  local ref=$1 branch=$2 upstream=$3 upstream_readme_size
  git merge-base --is-ancestor "$upstream" "$ref"
  git diff --exit-code "$upstream" "$ref" -- .github
  upstream_readme_size=$(git cat-file -s "$upstream:README.md")
  test "$(git show "$ref:README.md" | sed -n '1p')" = "> [!CAUTION]"
  git show "$ref:README.md" | awk -v name="$branch" 'NR <= 20 && index($0, name) { found = 1 } END { exit !found }'
  cmp <(git show "$ref:README.md" | tail -c "$upstream_readme_size") <(git show "$upstream:README.md")
}
check_source "$windows" "feat/windows" "$port_base"
check_source "$core" "feat/chat-core" "$base"
check_source "$muse" "feat/muse-chat" "$base"
check_source "$devin" "feat/devin-chat" "$base"
check_source "$platform" "feat/provider-platform" "$port_base"
test "$(git merge-base "$windows" "$core")" = "$anchor"
test "$(git merge-base "$windows" "$muse")" = "$anchor"
test "$(git merge-base "$windows" "$devin")" = "$anchor"
test "$(git merge-base "$muse" "$devin")" = "$core"
git merge-base --is-ancestor "$windows" "$platform"
git merge-base --is-ancestor "$core" "$platform"
test "$(git merge-base "$platform" "$muse")" = "$core"
test "$(git merge-base "$platform" "$devin")" = "$core"
git diff --exit-code "$windows" "$release" -- apps packages providers plugins scripts/postinstall.ts package.json bun.lock patches
git merge-base --is-ancestor "$release" HEAD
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
  test "$(git merge-base "$expected" "$patch")" = "$platform"
  git diff --exit-code "$platform" "$patch" -- .github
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
legacy=$(legacy_tree "$legacy_windows" "$muse" "$devin")
reverse=$(legacy_tree "$legacy_windows" "$devin" "$muse")
windows_last=$(legacy_tree "$muse" "$devin" "$legacy_windows")
git diff --exit-code "$legacy" "$reverse" -- "${source_paths[@]}"
git diff --exit-code "$legacy" "$windows_last" -- "${source_paths[@]}"
echo "Verified independent Muse and Devin merge orders"
