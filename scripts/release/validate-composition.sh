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

check_portable() {
  local ref=$1 branch=$2 parent=$3
  check_source "$ref" "$branch" "$port_base"
  git merge-base --is-ancestor "$parent" "$ref"
  test "$ref" != "$parent"
  test "$(git merge-base --all "$release" "$ref")" = "$port_base"
  git diff --exit-code "$port_base" "$ref" -- scripts/release
}

check_source "$windows" "feat/windows" "$port_base"
check_portable "$core" "feat/chat-core" "$port_base"
check_portable "$platform" "feat/provider-platform" "$core"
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
patches=()
for branch in "${qol_patches[@]}"; do
  echo "Checking $branch against the provider platform"
  patch=$(git rev-parse "$remote/$branch")
  check_portable "$patch" "$branch" "$platform"
  git merge-base --is-ancestor "$patch" HEAD
  for other in "${patches[@]}"; do
    test "$(git merge-base --all "$other" "$patch")" = "$platform"
  done
  patches+=("$patch")
done

portable=
check_orders() {
  local current=$1 next merged i
  shift
  if (( $# == 0 )); then
    if [[ -z "$portable" ]]; then
      portable=$current
    else
      git diff --exit-code "$portable" "$current"
    fi
    return
  fi
  for ((i=1; i <= $#; i++)); do
    next=${!i}
    merged=$(merge_source "$current" "$next")
    check_orders "$merged" "${@:1:i-1}" "${@:i+1}"
  done
}
check_orders "$platform" "${patches[@]}"

# Replay the original Windows overlaps once, then merge later edits from each side.
windows_base=9837f3e81e21e580742a89ec16ccb74f78a4bc72
panel_base=9dca37f93d3ba2449e0966df55504a03ba2e6cb5
qol_base=0a5848c7e94cf596efe183e942fd38b7c2095ef1
git merge-base --is-ancestor "$windows_base" "$windows"
git merge-base --is-ancestor "$panel_base" "$remote/feat/subagent-panel"
git merge-base --is-ancestor "$qol_base" HEAD

catalogs=(packages/i18n/locales/{cs,de,en,es,fr,id,it,ja,ko,nl,pl,pt-BR,ru,tr,uk,vi,zh-CN,zh-TW}/messages.po)
conflicts=(
  packages/agent-setup/src/paths.test.ts
  packages/cli/src/commands/stop/command.ts
  packages/host-service/src/chat-v3/agentEnv.ts
  packages/host-service/src/daemon/DaemonSupervisor.ts
  "${catalogs[@]}"
)
result=$(git merge-tree --write-tree --name-only --no-messages "$windows_base" "$panel_base") || test "$?" = 1
mapfile -t output <<< "$result"
diff -u <(printf '%s\n' README.md "${conflicts[@]}") <(printf '%s\n' "${output[@]:1}")

scratch=$(mktemp -d)
trap 'rm -f "$scratch/index"; rmdir "$scratch"' EXIT
export GIT_INDEX_FILE=$scratch/index
git read-tree "${output[0]}"

# Git merged these files cleanly but missed Windows packaging, process and pipe integration.
windows_integration=(
  apps/desktop/.gitignore
  apps/desktop/electron-builder.ts
  apps/desktop/electron.vite.config.ts
  apps/desktop/src/lib/electron-app/factories/app/setup.ts
  apps/desktop/src/main/index.ts
  apps/desktop/src/main/lib/app-environment.test.ts
  apps/desktop/src/main/lib/app-environment.ts
  apps/desktop/src/main/lib/legacy-app-name/pin.ts
  apps/desktop/src/main/lib/terminal-host/client.ts
  apps/desktop/src/main/provider-test/index.ts
  apps/desktop/src/main/provider-test/provider-test.test.ts
  apps/desktop/src/main/provider-test/provider-test.ts
  apps/desktop/src/shared/constants.ts
  apps/desktop/src/shared/provider-test.test.ts
  apps/desktop/src/shared/provider-test.ts
  packages/chat-runtime/src/harness/acp/rpcClient/rpcClient.ts
  packages/chat-runtime/src/providerWorker/proxy.ts
  packages/cli/src/lib/host/terminal-daemon.ts
  packages/host-service/src/daemon/DaemonSupervisor.test.ts
  packages/host-service/src/daemon/manifest.ts
)
git ls-tree "$qol_base" -- "${conflicts[@]}" "${windows_integration[@]}" | git update-index --index-info

apply_since() {
  local base=$1 tip=$2 snapshot merged
  git ls-tree "$base" -- README.md "${catalogs[@]}" | git update-index --index-info
  snapshot=$(git commit-tree "$(git write-tree)" -p "$base" -m "Verify Windows overlaps")
  merged=$(merge_source "$snapshot" "$tip")
  git read-tree "$merged"
}
apply_since "$windows_base" "$windows"
apply_since "$panel_base" "$portable"

git ls-tree "$qol_base" -- "${catalogs[@]}" | git update-index --index-info
changed_catalogs=$(
  git diff --name-only "$windows_base" "$windows" -- "${catalogs[@]}"
  git diff --name-only "$panel_base" "$portable" -- "${catalogs[@]}"
)
if [[ -n "$changed_catalogs" ]]; then
  # Published catalogs have a different order. Compare complete PO entries for later edits.
  node --input-type=module - "$windows_base" "$windows" "$panel_base" "$portable" "$qol_base" "$changed_catalogs" <<'NODE'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const [, , winBase, win, panel, portable, published, paths] = process.argv;
for (const path of new Set(paths.split("\n"))) {
  const entries = ref => execFileSync("git", ["show", ref + ":" + path], { encoding: "utf8" })
    .replace(/\n$/, "").split("\n\n");
  const expected = new Set(entries(published));
  for (const [base, tip] of [[winBase, win], [panel, portable]]) {
    const before = new Set(entries(base));
    const after = new Set(entries(tip));
    for (const entry of before) {
      if (!after.has(entry)) assert(expected.delete(entry), "Overlapping translation edits in " + path);
    }
    for (const entry of after) {
      if (!before.has(entry)) expected.add(entry);
    }
  }
  assert.deepEqual(entries("HEAD").sort(), [...expected].sort(), path);
  const blob = execFileSync("git", ["rev-parse", "HEAD:" + path], { encoding: "utf8" }).trim();
  execFileSync("git", ["update-index", "--cacheinfo", "100644", blob, path]);
}
NODE
fi

git diff --cached --exit-code HEAD -- "${product_paths[@]}" \
  ':(exclude)QoL-Features' ':(exclude)QoL-History.md' ':(exclude)docs/plugins.md'
echo "Verified 24 portable feature orders and their Windows QoL composition"
