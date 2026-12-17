# Devin provider for Paradev

Devin is an extended ACP provider. The host runs this package's worker in its own process. The worker owns the ACP connection to the Devin CLI through the shared ACP adapter in `packages/chat-runtime/src/harness/acp`, with Devin behavior supplied as hooks. There is no second ACP engine.

- Provider id (preset): `devin`
- Harness: `devin-acp`
- Publisher: `paradev`
- Required CLI: `devin` on the host, signed in with `devin auth login`. The manifest enforces no minimum version; use a current CLI that serves ACP v1 (the adapter targets the v1 behavior seen in Devin 3000.15).

## What runs

- `worker.ts` calls `serveProvider` with four handlers: `createAdapter`, `models`, `quota` and `history`.
- `createAdapter(ctx)` in `src/adapter.ts` starts one `devin acp --process-model in-process` process per chat. It uses ACP protocol version 1. Devin 3000.15 serves v1 directly and declines v2. It uses `ctx.command` and `ctx.env`. These come from the host-selected CLI. A dedicated process means that closing a chat leaves the shared daemon and terminal sessions alone.
- Host-managed plugin MCP servers come from `ctx.pluginMcpServers()`. The adapter reads them at start and at resume, never for model discovery. The manifest asks for `tools` plus `managedTools`, and for `delegate` plus `delegation`. So the host can also inject its subagents MCP server on launch and on resume.
- Attachments come from `ctx.resolveAttachment`. The worker stores no plugin credentials and no attachment bytes.

## Devin behavior

All `cognition.ai/*` keys live in `src/hooks.ts`. That file implements the generic `AcpHooks` contract, so the host ACP code names no vendor key.

| Behavior | Where |
| --- | --- |
| Mid-turn steering through `session/prompt`; errors surface later as a notice | `midTurnPrompts` hook plus the shared adapter |
| Subagent start, activity routing and completion summary; unknown-child activity falls through | `childEvent` hook plus the shared adapter |
| Per-model image support; a model without it gets a linked file | `modelSupportsImages` hook plus the shared adapter |
| Editable command as the fallback approval title | `approvalTitle` hook |
| Inference tool name on tool calls | `toolName` hook |
| Fusion ids match only themselves at session start | `exactStartOption` hook |
| Approval for a child tool call reported on the parent session goes under that child | Shared adapter, vendor-neutral |

## Modes

Chat modes are `accept-edits` (Code, the default), `smart`, `ask`, `plan` and `bypass` (Bypass Permissions, full access). A requested chat mode must be reported back by the agent before a prompt is sent, so a mode the CLI only confirms in a later update still applies to the first turn. Terminal `--permission-mode` accepts only `auto`, `accept-edits`, `smart` and `dangerous`. So chat `ask` and `plan` send no terminal flag, and full access has two names. `src/modes.ts` keeps both lists and the terminal conversion.

## Models and Fusion

`src/models.ts` merges two sources for the catalog.

1. ACP discovery. `discoverDevinAcpCatalog` uses the shared adapter. It opens a session with no MCP servers and no prompt. It then closes that session where the agent offers delete.
2. The CLI listing from `devin models list --format json --process-model in-process`. The listing groups effort levels under one model. It also keeps speed and context variants apart.

For chat, only ACP-reported model ids are offered. Effort levels are sent as a separate ACP config option. For a terminal launch, an effort is a sibling CLI model id. `devinTerminalModelArgs` makes that swap, and `devinTerminalEffortArgs` returns no flag because Devin has none.

Fusion pairs are exact. A Fusion id names one lead and one sidekick, and the sidekick keeps its own effort. The provider never builds pairs that Devin did not offer. It never derives an id from a label. So a wanted pair that is not listed resolves to no model, not to a near namesake. Offered pairs carry `lead` and `sidekick` facets in the catalog. The desktop filters on those facets, and the facets pass through the worker protocol unchanged. `src/fusion.ts` holds the parser and the exact-pair filters.

When ACP reports nothing, the bundled fallback models are shown with `availability: "unknown"`, so the host retries on reopen. A chat is never locked to an empty list. A failed CLI listing keeps the ACP catalog.

## Quota and history

`src/quota.ts` runs `devin auth status --process-model in-process`. It then reads the fresh cached status snapshot that command writes. It matches the snapshot to the signed-in email and team. It rejects stale, future and out-of-range readings. Daily and weekly windows are reported as used percent with their reset times. A suppressed window is hidden. A missing snapshot reports `unavailable`. It never reports zero use.

`src/history.ts` reads token counts from the Devin CLI session database. It uses Node's built-in SQLite when the runtime provides it, so the worker needs no native binding. Duplicate streamed and committed nodes count once. An absent or unreadable database rejects, so the host falls back to its built-in Devin history reader. Either way, history is best-effort and never blocks chat.

## Build and test

From the repo root, after `bun install` there, `bun run providers/build.ts devin` writes `providers/dist/devin/` with `provider.json` and `worker.mjs`; add `--pack` for the unsigned distribution pack. Stage that built folder or pack, never this source folder (see the install guide in `providers/README.md`; the desktop equivalent is Settings → Agents). In this folder, `bun test` runs the unit tests and `bun run typecheck` checks the types. No test calls a live provider.

## Adapting the hooks for another ACP agent

Copy the shape of `src/hooks.ts`, not the keys. Inside this monorepo, a provider author implements `AcpHooks` from `packages/chat-runtime/src/harness/acp/hooks.ts`. That contract is not part of the standalone SDK in `providers/sdk`: authors outside the monorepo write a normal SDK worker (`serveProvider` with their own adapter) or ship a plain-ACP manifest instead. See `providers/README.md`.

- Return a child id that you have namespaced yourself.
- Return `undefined` from `childEvent` for updates you do not own, so normal handling still runs.
- Keep each hook total and small. The adapter ignores a hook that throws, but a plain `safeParse` is clearer.
- Declare only the capabilities and access that your adapter honors. The host denies undeclared requests.
