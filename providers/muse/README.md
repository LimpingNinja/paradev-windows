# Muse Code provider for Paradev

Standalone downloadable chat provider that drives the Muse (`muse`)
natively over its MSP stdio protocol (`muse serve`). The adapter, item
mapping, approvals, model discovery, quota and usage-history readers ship
in this package, so the host needs no Muse-specific code.

- Provider id (preset): `muse`
- Harness: `muse-msp`
- Publisher: `paradev`
- Required CLI: `muse` 1.4.28 or newer, signed in with `muse login`

## What it does

| Area | Behavior |
| --- | --- |
| Chat | Full MSP sessions: start, quiet resume with workspace check, whole-session fork (no arbitrary message cut), prompt, steer, interrupt, `/compact`, skills as commands. Steer returns `false` only when Muse explicitly declines; a lost acknowledgement throws `MuseSteerUncertainError`, because the prompt may already have run and must not be resent |
| Items | Agent text, reasoning, plans, tool calls with edit and diff detail, images, notices, token and context usage, quota-limit and auth failures |
| Approvals | Native approval and user-input requests, answered through the host; pending requests are re-listed after resume |
| Plugin trust | Host-managed MCP servers are offered only after the `sessionMcp` grant and an explicit workspace-trust approval; declining keeps ordinary chat on the same connection. Trust restarts the CLI host with `--trust-workspace` before the session starts |
| Delegation | Advertised as `delegate` with `delegation` access, but not implemented in this worker. The host supplies its orchestration tools as managed MCP servers through the same pass-through, so they stay off until the `sessionMcp` grant and the same explicit workspace-trust approval; declining trust keeps chat without delegation tools |
| Children | Native subagents stay live after the parent turn, appear as background tasks, and support stop and message steering where Muse reports control |
| Models | Live MSP `model/list`, then `muse exec --list-models`, then the bundled model list. A failed request and a successful empty result both fall back without locking a chat to an empty list. Effort `max` is gated to the models that accept it |
| Quota | `muse usage --json` mapped to current-window and weekly accounts with plan and reset dates; signed-out, missing CLI and unreadable output are distinct states |
| History | Reads Muse session logs under `<data>/muse/sessions` (`XDG_DATA_HOME` or `~/.local/share`), deduped by run record id |

Approval modes: `onRequest` (default), `promptUnmatched`, `denyUnmatched`,
`allowAll` (full access). A requested start or resume mode is verified
against the mode Muse reports, corrected with `session/setApprovalMode`
and read back when needed; if Muse does not apply it, the start fails
instead of running with different privileges. Mid-session mode changes
follow the same rule: the adapter reads the actual mode back, refuses the
change if Muse kept the old mode, and holds new turns until the change
is settled.

## Package layout

```
provider.json   Manifest the installer verifies (format 1, api 1)
worker.ts       Worker entry: serveProvider({ createAdapter, models, quota, history })
worker.mjs      In-place dev bundle (generated, see Build); the staged artifact is providers/dist/muse/
src/            Adapter, wire schemas, items, approvals, input, modes,
                models, quota, history and their co-located tests
```

The worker receives the host-selected CLI command, environment and cwd
through the provider-worker handshake, plus host-brokered attachment
resolution and plugin MCP servers (including the host's orchestration
tools when delegation is enabled for the session). It never writes the
host journal; it only emits normalized adapter events.

## Build

Build inside the monorepo checkout (build-time only; the bundle has no
monorepo imports at runtime). From the repo root, after `bun install`
there:

```sh
bun run providers/build.ts muse   # canonical output: providers/dist/muse/{provider.json,worker.mjs}
bun run providers/build.ts --pack muse   # also writes the unsigned distribution pack
```

For a quick in-place bundle during development, `bun run --cwd
providers/muse build` writes `worker.mjs` beside `worker.ts` (generated;
never stage the source folder itself). `worker.ts` and `src/` import the
host worker entry and shared chat types by relative path from
`packages/chat-runtime`, `packages/chat` and `packages/shared`. Bun
bundles them and `zod` into `worker.mjs`; the result imports only `node:`
builtins and runs under a plain Node 22-compatible runtime with no
Electron or native modules.

## Test

```sh
bun test
bun run typecheck
```

Tests use scripted MSP transports and fixture logs. They never call a
live Muse account.

## Use

On the machine that will run the agent, keep the Muse (1.4.28 or
newer) installed and signed in (`muse login`). Stage the built artifact,
never the source folder — for example with a pack:

```sh
paradev providers verify muse-1.0.0.pack.json
paradev providers stage-pack muse-1.0.0.pack.json --trust-local --install
```

`--trust-local` approves an unsigned local pack on that machine only;
signed catalog installs use a trusted publisher key instead. The same
install is available in the desktop under Settings → Agents. Then pick
**Muse** in the composer. The terminal preset shape in
`provider.json` (`muse`, `--model`, `muse resume`, `muse exec`) matches
the Muse terminal agent, so terminal and chat stay separate explicit
choices. Full install, update and removal steps: `providers/README.md`.
