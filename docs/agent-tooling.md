# Agent tooling config

Commands and skills have a single source of truth. Each agent CLI then discovers only the paths it
supports, so the per-tool notes below describe current behavior rather than a guarantee that every
tool sees everything.

- Commands: `.agents/commands/`
- Skills: `.agents/skills/`

Everything else links to those:

| Path | Target |
| --- | --- |
| `.claude/commands` | `../.agents/commands` |
| `.claude/skills` | `../.agents/skills` |
| `.cursor/commands` | `../.agents/commands` |
| `.codex/commands`, `.codex/prompts` | `../.agents/commands` |

## Skill names after the Paradev rename

Paradev was called Superset. Skill text says Paradev, and a description says
"Paradev (formerly Superset)" so that agents and search connect the two names. Names that agents
and released builds look up keep `superset`:

- The CLI command `superset` (`paradev` is the same binary) and the `SUPERSET_*` variables.
- Repo skill `superset-settings` (`/superset-settings`, `$superset-settings`).
- Managed skill markers: `<!-- superset-managed-skill v1 -->` and `.superset-managed`.
- Disabled-skill keys (`superset/<skill>`) in saved settings.

Do not rename these. Agents have no skill alias: if a skill has two names, it shows two times
in the list. If it has only the new name, saved prompts and old habits that use the old name stop
working.

The managed skills themselves have only the new name: `~/.claude/skills/paradev/`
(`paradev:<skill>`), `~/.agents/skills/paradev-<skill>` and `~/.agents/commands/paradev/`.
Paradev's menus show `superset:<skill>` as an alias of `paradev:<skill>`. Details:
`docs/plugins.md`.

## Per-tool notes

- **Codex** layers trusted repo settings from `.codex/config.toml`; launch it normally from the repo
  instead of replacing `CODEX_HOME`. It discovers `.agents/skills/` automatically; invoke one
  explicitly with `$<skill-name>`.
- **OpenCode** uses `opencode.json`.
- **Mistral Vibe** reads `AGENTS.md` + `.agents/skills/` natively (trust via `--trust`; no
  `.agents/commands` support). Configure via `.vibe/config.toml`; MCP servers are `[[mcp_servers]]`
  TOML entries.
- **Kimi Code** reads `AGENTS.md` + `.agents/skills/` natively but not `.agents/commands`; configure
  through `~/.kimi-code/config.toml` or `KIMI_CODE_HOME`.
- **Grok Build** reads `AGENTS.md` per directory plus Claude Code files (`CLAUDE.md`,
  `.claude/rules/`). It does not discover project-local `.agents/commands` (only user-level
  `~/.agents/commands/`); configure through `~/.grok/config.toml`.

Agents other than Claude Code should read the relevant `.agents/skills/*/SKILL.md` when its
description matches the task.

## UFO

Install with `curl -fsSL https://ufo.ai/ufo | sh` and complete `ufo login` in a
terminal. Add the UFO preset in Settings → Agents. Launches run in the local
workspace with a positional prompt; resume uses `ufo --resume <conversation-id>`.
The wrapper reports launch identity, but UFO has no verified native lifecycle
hooks for turn completion or permission notifications. Automatic session-ID
discovery, usage history, model presets, and unattended one-shot runs are not
integrated. These command forms were checked against UFO v0.1.90's `--help`.

## Provider accounts (multi-login)

The Usage tab can hold several Claude Code / Codex logins and pick which one agents use. A login
is just a config dir the CLI is pointed at — `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, injected at PTY
and agent launch by `packages/host-service/src/trpc/router/usage/default-account.ts`, which also
publishes the selection to `$SUPERSET_HOME_DIR/state/default-*` pointer files. The agent wrappers
re-read those at every launch (`buildDefaultAccountResolver` in agent-setup), so a switch reaches
existing terminals the next time the agent starts; a value the user exported by hand always wins.
Paradev never touches the credential stores; the provider CLIs own every login end to end.

Accounts in Paradev's router come first. They are stored once per person in the router
(`AGENT_ROUTER_URL`), not on a machine, and host-service's `agentRouter` procedures manage them.
When the person has a working router account for an agent, host-service writes the router URL to
`$SUPERSET_HOME_DIR/state/agent-router-<agent>-<organizationId>` and the wrapper sends that agent's
calls to the router, which tries the person's accounts in order. This includes an agent config with
its own key or config dir. The person orders their accounts in Settings → Agents, and
`$SUPERSET_HOME_DIR/state/account-order` holds that order for every agent. When the first usable
account of an agent in it is a local login, `state/agent-local-default-<agent>` exists and the
wrapper skips the router. The local profiles below
are the fallback when there is no router account. Your own `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`
always wins. Claude Code shows a notice that claude.ai connectors are off while it uses an API key
helper.

Because those CLIs read *everything* from their active config dir, a second dir would otherwise
mean a second, empty setup. `packages/agent-setup/src/provider-profiles.ts` provisions each
non-default profile from the default account (`~/.claude`, `~/.codex`):

- Capability directories (`skills/`, `plugins/`, `agents/`, `commands/`, `output-styles/`;
  `prompts/` for Codex) are **symlinked** at the default account's, so anything installed later is
  shared with no sync step.
- Files (`CLAUDE.md`, `config.toml`, `AGENTS.md`) are **copied**, and `settings.json` /
  `.claude.json` are **key-merged** — the CLIs rename-replace files, which would silently break a
  file symlink.
- Copies and merged keys are recorded in `<profile>/.superset-profile.json`, so anything the user
  changes inside a profile is never overwritten by a later provision.
- Claude session state (`projects/`, `sessions/`, `history.jsonl`, …) is shared too — by symlink,
  which is safe there because transcripts are append-only — so every account sees one
  conversation history and `--resume` list
  (`packages/host-service/src/trpc/router/usage/session-share.ts`; existing trees are merged in,
  live sessions included).
- Per-account and never shared: credentials, `oauthAccount`/`userID` identity and per-project
  state in `.claude.json`, auth-related settings keys, and Paradev's own lifecycle hooks
  (written per profile).

Provisioning is idempotent and runs when an account is added, when one is selected, and at host
boot for the selected accounts (`usage/account-provisioning.ts`).

## Discovering Paradev CLI commands

Agent-facing text (`AGENTS.md`, skills, prompts) should point agents at `superset schema` to learn
what commands and options exist, not at `--help` text. It prints every command, option and argument
as JSON, so an agent reads exact names and types with `jq` instead of parsing help text. Keep
`--help` for text a human reads.

```bash
superset schema | jq -c '[.commands[] | recurse(.commands[]?) | .path]'
superset schema | jq '.commands[] | select(.path==["terminals"]) | .commands[] | {path, options: [.options[].name]}'
```

Each command carries `path`, `description`, `options`, `args` and nested `commands`; the top level
also has `globalOptions`. The whole document is about 100 KB, so always filter it. For a command that
exists only in this worktree, read the from-source CLI with
`bun run --cwd packages/cli dev schema 2>/dev/null | jq ...`; it can list commands the installed
CLI does not have yet.

`superset sessions` (`create`, `list`, `read`, `send`, `close`, `resume`, `open`, `import`) is the
chat-only namespace targeting `sessions.*` on the host; `search`, in the same namespace, asks the
cloud API instead. The host accepts only supported chat providers, with
no fallback to `agents.run` or `terminal.*`; `superset agents` and
`superset terminals` remain unchanged for terminal-backed agent runs.

`superset schema` exists from CLI 1.34.0, and the probes need `jq`. Skills ship with the plugin, not
with the CLI, so a skill cannot assume either. For a bare "does this command exist" check, use the
exit code of `--help` instead; it works on every CLI version, needs no `jq`, and prints nothing:

```bash
superset feedback --help >/dev/null 2>&1 && echo supported
```

When a skill wants the schema's output and must still work on an older CLI, pipe through `jq -e`
and fall back to `--help`. `-e` matters: without it, `jq` exits 0 on the empty input an old CLI
produces, and the fallback never runs.

```bash
superset schema 2>/dev/null | jq -re '.commands[] | select(.path==["terminals"]) | .commands[].path[1]' || superset terminals --help
```

## ACP chat sessions

Use `superset sessions` for conversations, `superset agents` for the existing agent launch commands,
and `superset terminals` for PTYs. Existing commands keep their behavior.

```bash
superset sessions create --local --workspace WORKSPACE_ID --agent claude --prompt "Review the diff"
superset sessions list --local --workspace WORKSPACE_ID
superset sessions read --local --workspace WORKSPACE_ID --session CHAT_SESSION_ID
superset sessions read --local --workspace WORKSPACE_ID --session CHAT_SESSION_ID --limit 50 --before '{"epoch":"EPOCH","seq":42}'
superset sessions send --local --workspace WORKSPACE_ID --session CHAT_SESSION_ID --prompt "Continue"
superset sessions open --local --workspace WORKSPACE_ID --session CHAT_SESSION_ID
superset sessions close --local --workspace WORKSPACE_ID --session CHAT_SESSION_ID
superset sessions resume --local --workspace WORKSPACE_ID --session CHAT_SESSION_ID
superset sessions import --local --workspace WORKSPACE_ID --agent claude --native-session PROVIDER_SESSION_ID
superset sessions search "acpAdapter upload" --limit 10
```

`sessions search` asks the cloud API, not a host: it finds your chats that are stored in the cloud,
which are every chat on a cloud workspace, every chat moved there, and every chat whose move started
but did not finish, one row per conversation.
It takes no `--workspace`.

The host resolves the selected agent to an installed ACP harness. It does not check the `acp-chat`
rollout flag: the desktop gates the chat UI and the API gates automation dispatch. Unsupported
agents and hosts without the new router return an error; these commands never start a terminal.
Old hosts produce an update instruction instead of falling back to `agents.run`.

`--agent` takes a preset that has a chat harness: `claude`, `codex`, `opencode`, `pi`, `agy`
(Antigravity) and `pdev`. It also takes the id of an agent config built from one of them, unless its command
resolves to a preset with no chat harness (a Pi config that runs `omp`). `ACP_HARNESS_BY_PRESET` in `packages/chat/src/core/harness/harness.ts`
is the list, and the host's copy in `acpCatalogue.ts` must match it. An installed downloadable
provider (next section) is used through the managed agent config the host creates for it, not by
adding its id to that preset list.

`sessions read --json` returns the newest page of events, in journal order, with a `nextBefore`
cursor. To read older events, pass that cursor as JSON to `--before`. `nextBefore` is `null` on the
oldest page.

A chat session ID identifies the host's journal. A provider session ID identifies the conversation
inside Claude, Codex, or another ACP agent. `sessions resume --session` accepts the former and
returns the live chat session ID. A stopped chat starts again under the same ID; it gets a new one
only when its agent config is gone or another chat already runs the conversation. `sessions import
--native-session` accepts the latter, with `--agent`, and adopts that conversation into a new chat.
`sessions create` always starts a new chat. `sessions send` resumes a stopped chat first and returns
the session ID the prompt went to. While the agent is mid-turn the prompt is queued until the turn
ends; `--mode steer` sends it at the running turn: an agent that supports steering takes it into the
turn, and for one that does not the turn is interrupted and the prompt runs next. A prompt that a
steering agent declines waits in the queue. `sessions list` lists Paradev-saved sessions for the workspace;
native provider discovery remains available in the chat header's history menu.

`sessions create`, `import` and `resume` also open the chat in a background tab of the host's
desktop app when one is attached; a desktop never opens a chat by finding it. To show an existing
session, run `superset panes new-tab --workspace WORKSPACE_ID --session CHAT_SESSION_ID`, with
`--focus` to select it.

Automations check the owner's `acp-chat` flag in the API, then the host's `sessions.capabilities`. Eligible runs use
`sessions.create`; unsupported agents retain terminal launches. Hosts without the sessions router
keep the previous `agents.run` chat request, but only an exact missing-procedure response triggers
that compatibility path. A launch timeout or other failure must not start a second agent.

Chat runs save their actual chat session ID, plus a terminal-compatible ID for older clients. The
API registers a cloud metadata row before linking the run; the transcript stays in the host journal.
Run links prefer the chat ID and open or focus a chat pane. Older terminal links still work.

Cloud chat launches remain Claude-only. Fresh cloud runs bind their workspace before provisioning,
carry the automation run ID through first boot, and report the session back after launch. Reporting
is scoped to that sandbox, organization, creator, and run. A failed report is kept in the launch
marker and retried on host-service restart without launching another agent. Sandbox changes reach
cloud workspaces only through a published host-service/sandbox bundle.

## Testing the CLI and skills against the dev app

The dev desktop app is local-first: it registers its host service under a
local-db organization (e.g. `a1b2c3d4-…`), which is unrelated to the org your
`superset auth login` lands in. So a plain `bun run --cwd packages/cli dev …`
authenticates as the wrong org and can't find the running dev host — host-scoped
commands (`browser`, `terminals`, …) fail with "host service isn't running".

Use the wrapper instead:

```bash
bun scripts/dev-cli.ts browser list --workspace <id> --json
bun run cli:dev -- browser open --workspace <id> --url http://localhost:3000
```

`browser open` creates a live browser pane in the background and leaves the user
in their current workspace. Pass `--show` only when you intend to bring the browser
to the user’s attention by switching to its workspace. `--target new-tab` controls
where the pane is created; it does not imply `--show`.

To test in-development *skills* in Claude Code, run `bun run dev:skills`: it
mirrors this worktree's `plugins/paradev` into `~/.claude/skills/superset-dev`
(a renamed copy so it doesn't collide with the installed prod `superset` plugin),
exposing them as `/superset-dev:<skill>`. Re-run after editing a skill, then
`/reload-plugins`. In production the skills ship inside the real `superset`
plugin, so there's no collision — this is dev-only.

`bun scripts/dev-cli.ts` finds the live host manifest under `<worktree>/paradev-dev-data/host/*`,
then runs the dev CLI with `SUPERSET_HOME_DIR` (the dev data dir),
`SUPERSET_ORGANIZATION_ID` (the live host's org), and a placeholder
`SUPERSET_API_KEY` (local host commands use the manifest token, not this). Start
`bun run dev:desktop` and open a workspace first, or the wrapper reports no live
host. `SUPERSET_ORGANIZATION_ID` is a general CLI override (mirrors
`SUPERSET_API_KEY`), not dev-only.

The whole dev stack binds fixed ports off `SUPERSET_PORT_BASE=3960`, so only one
`dev:desktop` (or `dev`) stack runs at a time across all worktrees. A `predev`
preflight (`scripts/check-dev-ports.ts`) runs automatically: it frees ports left
by a crashed stack in *this* worktree, and if another worktree/process holds
them it aborts with the offending pids instead of the cryptic
`Address already in use` crash. To run a second worktree's stack, stop the first.

## Cross-provider subagents

A subagent is a real chat session under a parent chat session. It can use a
different provider from the parent, because the host session service starts
it. Do not add vendor-specific code for one child provider. The host owns
workspace access, parent checks, permissions, rate and depth limits, and
the journal link. It writes a `paradev_subagent` tool-call item in the
parent journal. The item id is the `parentItemId` that create returns. The
host also sends the completion notice, so callers do not poll for it.

Use the CLI from a shell when a person or a script drives the work:

```bash
superset subagents create --local --workspace WORKSPACE_ID --parent PARENT_SESSION_ID --agent codex --prompt "Review the diff"
superset subagents list --local --workspace WORKSPACE_ID --parent PARENT_SESSION_ID
superset subagents send --local --workspace WORKSPACE_ID --child CHILD_SESSION_ID --prompt "Continue"
superset subagents stop --local --workspace WORKSPACE_ID --child CHILD_SESSION_ID
superset subagents read --local --workspace WORKSPACE_ID --child CHILD_SESSION_ID
```

`create` returns `childSessionId`, `parentSessionId` and `parentItemId`. It
accepts `--model`, `--effort`, `--mode` and `--title` for the child launch.
Pass `--command-id` with a stable value when a caller may retry the same
create. The host returns the first result for that key instead of starting
a second child. `list` returns one row per child with `childSessionId`,
`parentItemId`, `title`, `agent` and `status`. Those rows drive the
subagent row in the parent transcript. `read` reads the child journal. The
host handles its permissions as it handles an ordinary session, so a
caller gains no new access by reading through a parent.

### Scoped MCP server for parent agents

A parent agent does not call the CLI. The host starts one local stdio MCP
server for that parent and injects it through ACP or MSP like any other
MCP server. The command is hidden because a person does not type it:

```bash
superset subagents serve --workspace WORKSPACE_ID --parent PARENT_SESSION_ID
```

The host binds one parent and workspace at launch. All seven scoped tools
use that binding. The five linked actions are `subagents_create`,
`subagents_list`, `subagents_send`, `subagents_stop` and `subagents_read`.
They ignore caller-supplied routing fields. The two discovery tools reject
unexpected fields. Never forward a model-supplied workspace, parent or host ID.

For linked work, call `subagents_create` directly with a known agent and
any requested options. Omit unspecified options. Reuse confirmed answers
on resume. Skip auth, help, schema and list setup.

- If the configuration is unclear, call `subagents_profiles({})` once.
  Select a redacted chat configuration from `items` and pass its `agent`
  UUID. The host resolves a preset ID to its first configured row, even
  when that row is terminal-only. In that case none of the chat choices
  for the preset has `isDefault: true`.
- If a named model or effort still needs an ID, call `subagents_models({agent})`
  once for that agent. Add `query` to filter model IDs and labels. Use
  exact IDs and keep each effort with its model. Check `availability`.
  A `reported` catalog comes from the host. An `unknown` catalog contains
  unverified suggestions. Defaults describe the full catalog.

A lookup alone starts no child. If a required tool or exact choice is
unavailable, explain what is missing and stop. A standalone session,
terminal or new workspace requires an explicit request.

People and scripts can run the same lookups against a local host.
Replace the placeholders and omit `--query` for the full catalog.

```sh
paradev agents profiles --local --json
paradev agents models --local --workspace WORKSPACE_ID --agent AGENT_ID --query "MODEL_NAME" --json
```

Authoring rules for callers and orchestrators:

- Start the server once per parent session, with the flags above. Do not
  share one server between parents, because its scope is fixed at launch.
- Give each create a `commandId` when the parent may retry it. Reuse the
  value only for the same create, never for new work.
- Treat `parentItemId` as the link to the parent journal item. Open the
  child by `childSessionId` when you need its own transcript.
- Do not assume a child provider, model, or mode. Pass only the fields the
  user or the task chose, and let the host apply the agent defaults.
- Expect host errors for a missing parent, a full rate or depth limit, or
  a provider that cannot chat. Show that error to the user. Do not fall
  back to a terminal agent, because that would change the permissions.
- Stop with `subagents_stop` when the task ends early. The transcript stays
  readable after the stop, as it does for an ordinary session.

Old hosts have no `subagents` router. Both the CLI and the MCP server then
report that the host needs an update. They never fall back to `sessions`
or to a terminal launch.

## Downloadable chat providers

A provider package (`provider.json` plus a bundled `worker.mjs`, or a plain
ACP manifest) adds a chat agent to a host with no host change. `paradev
providers` (alias `provider`) manages this machine's provider store. These
commands act on the local app home: they take no `--local`, `--workspace`
or login, and `verify` runs no provider code. In the desktop app, use
**Settings → Agents → Chat Agent Marketplace** on the local host to
inspect a catalog or import a provider pack.

```bash
paradev providers verify example.studio-1.0.0.pack.json
paradev providers stage-pack example.studio-1.0.0.pack.json --trust-local --install
paradev providers stage providers/dist/example.studio --trust-local --install
paradev providers list --available
paradev providers inspect example.studio
paradev providers install example.studio --digest sha256:...
paradev providers disable example.studio
paradev providers enable example.studio
paradev providers update example.studio --digest sha256:...
paradev providers rollback example.studio
paradev providers remove example.studio
```

Staging copies verified files into the store. Only `--install` (or a later
`install` with the reviewed `--digest`) makes new chats use a version, and
running chats keep the digest they started with. `--trust-local` approves
one unsigned local package on this machine, where its code runs with your
operating system rights. Signed packs and catalogs instead need the
publisher key first (`paradev providers trust add <publisher> --key
<public-key.pem>`; see also `catalog`, `stage-catalog`, `trust list`,
`trust remove` and `trust revoke-digest`). Publishers use `keygen --out
<key-folder>`, `pack <folder> --out <pack> [--sign-key <pem>]` and `sign
<folder> --key <pem>`. `gc` deletes versions that no install, staged entry or running chat holds.
Learn exact options with `paradev schema`, as above.

Some providers require a separate CLI or sign-in on the host. Build,
author-kit, install and test steps live in `providers/README.md`. In short:
`bun run providers/build.ts [--pack] [dir ...]` builds to
`providers/dist/<id>/` and, with `--pack`, writes unsigned packs plus the
standalone `providers/artifacts/provider-author-kit/` (its own `build.ts`,
`sdk/` and `example/`, so it builds with no Paradev checkout).
`bun run check:providers` runs the packaged-provider gate in
`providers/verification/` against a temporary home, with no vendor account
or live provider call.

## MCP

There is currently no committed repo-level MCP config. MCP servers are configured per tool by the
developer. If a shared set is reintroduced, put it in `.mcp.json` and have `.cursor/mcp.json` link
to it.
