#!/usr/bin/env bash
set -euo pipefail

remote=${REMOTE:-origin}
main=$(git rev-parse "$remote/main")
windows=$(git rev-parse "$remote/feat/windows")
core=$(git rev-parse "$remote/feat/chat-core")
platform=$(git rev-parse "$remote/feat/provider-platform")
release=$(git rev-parse "$remote/release/windows")
port_base=$(git show "$release:.github/workflows/build-windows.yml" | awk '$1 == "WINDOWS_PORT_BASE:" { print $2 }')
[[ "$port_base" =~ ^[0-9a-f]{40}$ ]]

record=$(node --input-type=module - "$main" <<'NODE'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { splitReadme } from "./scripts/release/windows-main-stable-sync.mjs";

const show = path => execFileSync("git", ["show", path], { encoding: "utf8" });
const readme = splitReadme(show(process.argv[2] + ":README.md"));
assert(readme, "Missing Windows intro or stable base record on main");
const { baseTag, baseCommit, suffix } = readme;
assert.equal(suffix, show(baseCommit + ":README.md"));
assert.equal(baseTag, "desktop-v" + JSON.parse(show(baseCommit + ":apps/desktop/package.json")).version);
console.log(baseTag, baseCommit);
NODE
)
read -r tag stable <<< "$record"
case ${1:-} in
  --fetch-upstream)
    git fetch --no-tags https://github.com/ParadevAI/Paradev.git "refs/tags/$tag"
    verified=$(git rev-parse 'FETCH_HEAD^{commit}')
    ;;
  "") verified=${STABLE_UPSTREAM_COMMIT:-92f622bd186137bd508bb585024fadff536f0200} ;;
  *) echo "Usage: $0 [--fetch-upstream]" >&2; exit 2 ;;
esac
echo "Checking main against $tag ($verified) and Windows against $port_base"
if [[ "$stable" != "$verified" ]]; then
  echo "Main records $stable for $tag, expected $verified" >&2
  exit 1
fi
git merge-base --is-ancestor 92f622bd186137bd508bb585024fadff536f0200 "$port_base"
git merge-base --is-ancestor "$port_base" "$stable"
git merge-base --is-ancestor "$stable" "$main"
git cat-file -e "$main:.github/workflows/build-upstream-windows.yml"
git diff --exit-code "$stable" "$main" -- . ':(exclude)README.md' ':(exclude).github/workflows/build-upstream-windows.yml'

check_source() {
  local ref=$1 branch=$2 upstream=$3 upstream_readme_size
  git merge-base --is-ancestor "$upstream" "$ref"
  git diff --exit-code "$upstream" "$ref" -- .github
  upstream_readme_size=$(git cat-file -s "$upstream:README.md")
  test "$(git show "$ref:README.md" | sed -n '1p')" = "> [!CAUTION]"
  git show "$ref:README.md" | awk -v name="$branch" 'NR <= 20 && index($0, name) { found = 1 } END { exit !found }'
  cmp <(git show "$ref:README.md" | tail -c "$upstream_readme_size") <(git show "$upstream:README.md")
}
core_base=$(git merge-base "$port_base" "$core")
anchor=$(git merge-base --all "$windows" "$core")
test "$(git rev-parse "$anchor^")" = "$core_base"
test "$(git diff --name-only "$core_base" "$anchor")" = "README.md"
check_source "$windows" "feat/windows" "$port_base"
check_source "$core" "feat/chat-core" "$core_base"
check_source "$platform" "feat/provider-platform" "$port_base"
git merge-base --is-ancestor "$windows" "$platform"
git merge-base --is-ancestor "$core" "$platform"
git merge-base --is-ancestor "$windows" "$release"
git merge-base --is-ancestor "$release" HEAD
git merge-base --is-ancestor "$platform" HEAD

product_paths=(
  . ':(exclude)README.md'
  ':(exclude).github/workflows/build-upstream-windows.yml'
  ':(exclude).github/workflows/build-windows.yml'
  ':(exclude).github/workflows/windows-pipeline.yml'
  ':(exclude).github/workflows/validate-composition.yml'
  ':(exclude)scripts/release/validate-composition.sh'
  ':(exclude)scripts/release/*windows*.mjs'
  ':(exclude)scripts/release/windows-qol-*.paths'
)
git diff --exit-code "$windows" "$release" -- "${product_paths[@]}"
git diff --exit-code "$release" HEAD -- .github scripts/release \
  ':(exclude).github/workflows/validate-composition.yml' ':(exclude)scripts/release/validate-composition.sh'

git show HEAD:QoL-Features/patches.md | awk '
  !/^- [^[:space:]]/ { print "Expected a QoL patch bullet at line " NR > "/dev/stderr"; exit 1 }
  END { if (!NR) exit 1 }
'

export GIT_AUTHOR_NAME=composition GIT_COMMITTER_NAME=composition
export GIT_AUTHOR_EMAIL=composition@localhost GIT_COMMITTER_EMAIL=composition@localhost
merge_source() {
  local tree
  tree=$(git merge-tree --write-tree "$1" "$2") || { echo "$tree" >&2; return 1; }
  git commit-tree "$tree" -p "$1" -p "$2" -m "Verify composition"
}

qol_patches=(
  feat/subagent-panel
  feat/muse-provider
  feat/devin-provider
  feat/agent-tooling
)
expected=$platform
reverse_order=()
for branch in "${qol_patches[@]}"; do
  echo "Checking $branch against the provider platform"
  patch=$(git rev-parse "$remote/$branch")
  git merge-base --is-ancestor "$patch" HEAD
  test "$patch" != "$platform"
  test "$(git merge-base --all "$expected" "$patch")" = "$platform"
  git diff --exit-code "$platform" "$patch" -- .github
  expected=$(merge_source "$expected" "$patch")
  reverse_order=("$patch" "${reverse_order[@]}")
done
reverse=$platform
for patch in "${reverse_order[@]}"; do
  reverse=$(merge_source "$reverse" "$patch")
done
git diff --exit-code "$expected" "$reverse"
git diff --exit-code "$expected" HEAD -- "${product_paths[@]}" \
  ':(exclude)QoL-Features' ':(exclude)QoL-History.md' ':(exclude)docs/plugins.md'
echo "Verified Windows, provider platform and independent QoL features"
