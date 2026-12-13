# Paradev chat providers

A provider package adds a chat agent to Paradev without a change to the desktop or host. The host owns the transcript, approvals, accounts, workspace policy and process lifecycle. The provider owns its CLI or protocol translation, model discovery, controls, commands and usage parsing; it never writes the journal.

Two integration paths exist:

| Path | You ship | The host runs |
| --- | --- | --- |
| Worker | `provider.json` plus a bundled `worker.mjs` built from `worker.ts` | The worker in its own Node 22-compatible process, speaking newline-delimited JSON-RPC over stdio |
| Plain ACP | `provider.json` only, with an `acp` engine | Your agent's own ACP command directly, with the host's standard ACP controls |

## Layout

```text
providers/
  build.ts          Build tool. Run: bun run providers/build.ts [dir ...]
  sdk/              Standalone author SDK. No Paradev checkout imports.
  example/          Working third-party style provider built on the SDK.
  muse/             First-party Muse provider (worker).
  devin/            First-party Devin provider (worker).
  verification/     Packaged-provider end-to-end checks. See verification/README.md.
  dist/<id>/        Build output. Ignored by git, one folder per manifest id.
```

A provider source folder carries its own `provider.json`, `worker.ts` (worker engine only), optional `icon.png`, sources and tests. Keep only portable JavaScript in the worker: Node 22 built-ins and code bundled into the single file. No Electron imports, no Bun runtime APIs, no native addons (`.node`, `process.dlopen`, `better-sqlite3` and similar), and no bare runtime dependencies in the output. The build checks all of these and fails the provider when the bundle is not self-contained.

## The manifest

`provider.json` is the contract the installer and host validate before any code runs. It follows `providerManifestSchema` in `packages/shared/src/chat-providers.ts` (format `1`, api `1`):

- `id` is the stable publisher-owned package and preset id (for example `example.studio`); `harness` is the journal compatibility key. A version never changes identity, and an installed package cannot claim a built-in identity without a verified migration record.
- `binary`, `minVersion` and `loginArgs` describe the vendor CLI the user still needs. The host resolves the executable; the manifest never carries shell text.
- `capabilities` states what the adapter implements (`chat` is required; add `terminal`, `models`, `quota`, `history`, `resume`, `fork`, `steer`, `tools`, `images`, `nativeChildren`, `controls`, `delegate` only when the code honors them). `access` states the powers the package requests (`workspace`, `workspaceWrite`, `login`, `usage`, `managedTools`, `process`, `vendorNetwork`, `delegation`); undeclared host requests are denied, and `tools` requires `managedTools`.
- `engine` is `{ "kind": "worker", "entry": "worker.mjs" }` or `{ "kind": "acp", "args": [...], "protocolVersion": 1 }`. ACP `args` is an argument array, never a command string.
- `models`, `efforts`, `startModes` (with an existing `defaultModeId`) and `terminal` seed the pickers before discovery. A running session's reported selections override the static lists.
- A start mode may declare `permissionLevel` — `read-only`, `ask`, `auto` or `full` — to state what it may do without asking. A host that delegates work to child sessions uses it to keep a child at or below its parent: a custom mode with no level and no native name the host knows cannot be proven safe and cannot start a child. `fullAccess: true` always counts as `full`, so it cannot pair with a lower level, and a level can never lower a native name the host already knows is stronger (a mode called `bypassPermissions` stays full access). Declare the level the mode really has; when a mode learns to edit or run tools, raise its level in the same change. The example's `review` is `read-only` because its mock only replies with text, and `collaborate` is `ask`.
- `icon` may be the literal `icon.png`; the file must then sit beside the manifest and be a real PNG under 2 MiB.

## Building

Run these from the repo root, after `bun install` there:

```sh
bun run providers/build.ts            # every providers/<dir> with a provider.json (same as bun run build:providers)
bun run providers/build.ts example    # one provider, by source directory name
bun run providers/build.ts muse devin
```

The build validates the manifest, bundles `worker.ts` with every dependency inlined (`Bun.build`, target `node`, ESM), and rejects bundles that still import a bare package, a relative or absolute path, a native addon marker or a Bun runtime API. A failed build leaves the previous output for that provider untouched. With no names, a provider whose `worker.ts` does not exist yet is skipped with a warning; naming it directly is an error, so a half-written provider cannot pass silently. An `acp` engine needs no worker: the build copies the manifest and icon only and warns when a stray `worker.ts` would be ignored.

The root `package.json` lists provider workspaces explicitly (`providers/devin`, `providers/example`, `providers/muse`, `providers/sdk`, `providers/verification`), never as a `providers/*` glob, so the generated `providers/dist` and `providers/artifacts` folders can never look like unfinished workspaces to Bun or Sherif. A new provider package joins by adding one explicit `providers/<dir>` entry to that list in the same change; generated output folders are never added. After the edit, run `bun install --frozen-lockfile --ignore-scripts`, `bun run providers/build.ts` and `bunx sherif` (CI's Sherif job) and keep all three green; a deliberate dependency change updates the lockfile in its own change, never as a side effect of adding a workspace.

Output lands in `providers/dist/<manifest-id>/` with exactly `provider.json`, `worker.mjs` (worker engine) and `icon.png` when declared. Both `providers/dist/` and any in-place `worker.mjs` built by a provider's own `build` script are generated artifacts: `providers/.gitignore` covers them, so never commit a built worker.

The build log's digest is the package digest the installer computes (`computeDigest` in `packages/agent-setup/src/provider-store/package.ts`): every output file except `provider.sig.json`, sorted by path, hashed as `path, NUL, per-file sha256, newline`, reported as `sha256:<hex>`. Build logs and `paradev providers verify`, `pack` and `inspect` therefore agree on one digest for one file set. Rebuilding an unchanged provider from the same layout reproduces it exactly; building the copied author kit from a different folder changes only the bundles' source-path comments and so produces a different but self-consistent digest.

## Distribution packs and the author kit

```sh
bun run providers/build.ts --pack            # build all, then pack unsigned distribution files
bun run providers/build.ts --pack example    # one provider
```

`--pack` writes `providers/artifacts/<id>-<version>.pack.json` for each built provider (`muse`, `devin`, `example.studio`), plus a standalone `providers/artifacts/provider-author-kit/`. Packs are unsigned: no keys are read and nothing is published. A pack is one JSON file with the manifest digest and a base64 copy of every package file; the build refuses to finish when the pack digest differs from the build digest. `providers/artifacts/` is ignored like `providers/dist/`.

The author kit is a self-contained mini provider tree: `build.ts` (the standalone build and pack tool), `sdk/`, `example/`, this guide and a kit `package.json`, with no `node_modules` and no Paradev checkout imports. The example's own scripts keep working inside it because `../build.ts` now exists at the kit root. From the kit root, with Bun and Node 22 available:

```sh
bun install
bun run build.ts --pack example   # dist/example.studio plus artifacts/example.studio-1.0.0.pack.json (bun run build packs every kit provider)
bun test                          # SDK and example tests
bun run typecheck                 # sdk and example tsc --noEmit
```

Copy `example/` under a new name to start your own provider; the kit build tool finds every folder with a `provider.json`, validates it with the SDK's manifest validator, bundles the worker and writes the same digest and pack format as the installer.

The same result from the real CLI, on a machine with `paradev` installed:

```sh
paradev providers verify providers/dist/example.studio
paradev providers pack providers/dist/example.studio --out example.studio-1.0.0.pack.json
```

Signing is a separate publisher step and is never part of the build: `paradev providers keygen --out <key-folder>` writes an Ed25519 key pair there, then either `paradev providers pack <folder> --out <pack> --sign-key <private-key.pem>` or `paradev providers sign <folder> --key <private-key.pem>`. Users add the public key with `paradev providers trust add <publisher> --key <public-key.pem>` before a signed pack or catalog entry can stage without local approval.

## Independent install guide

No source checkout is required. On the machine running the host, open **Settings → Agents → Chat Agent Marketplace**. Import a pack file or inspect a signed catalog, then review the publisher, digest and access before installation. The following steps use the local CLI.

1. Get one pack file, for example `example.studio-1.0.0.pack.json`, and keep its digest from the distributor. Unsigned packs need explicit local approval because provider code runs with your operating system rights.
2. Check it without running provider code: `paradev providers verify example.studio-1.0.0.pack.json`. Confirm the id, version, publisher and digest match what you expected.
3. Stage and activate it: `paradev providers stage-pack example.studio-1.0.0.pack.json --trust-local --install`. Staging alone (`stage-pack` without `--install`, or `paradev providers stage <folder> --trust-local` for an unpacked `providers/dist/<id>` folder) only copies the verified files into the machine store; `--install`, or `paradev providers install example.studio --digest sha256:...` afterwards, makes new chats use it.
4. Confirm with `paradev providers list --available` and `paradev providers inspect example.studio`. The vendor CLI from the manifest (`binary`, at or above `minVersion`) must be installed and signed in separately; the provider package never carries it.
5. Manage it with `paradev providers disable`, `enable`, `update`, `rollback` and `remove` (each takes the provider id; `install`, `update` and `rollback` act on a `--digest` you name, and `rollback` without one uses the previous version). Running chats keep the version they started with; transcripts stay readable after removal, and removing the package never deletes the vendor account or its local history.

## Limits

- Provider code is not sandboxed. An installed worker and the vendor CLI it drives run with your operating system rights, so only install packs whose publisher and digest you trust. Unsigned packs always need explicit local approval (`--trust-local` or the desktop consent); catalog packs must be signed and never accept local approval instead.
- The package never carries the vendor CLI, an account or credentials. Install and sign in to that CLI separately on the host machine; a missing or too-old CLI blocks new chats, not the install.
- Format and wire API are `1`. A worker must stay portable JavaScript for a Node 22-compatible runtime: Node built-ins plus bundled code only, no native addons and no runtime package installs.
- Updates, rollback, disable and removal affect new chats. A running chat stays on its pinned digest until it ends, and a version a running chat holds is kept until then.
- Optional pieces stay optional: missing model discovery falls back to the manifest list, and missing quota or history must never block chat.

## The SDK

`providers/sdk` is the public author surface (package name `@paradev/provider-sdk`; in this repo it is a private workspace, so copy the folder — the author kit already includes it — and import it by relative path as the example does). A third-party worker needs no Paradev checkout. Its wire protocol is API 1, the same major the host negotiates in the `hello` handshake: the worker answers with its api and feature list (`chat`, `event`, `resolveAttachment`, plus `models`, `quota`, `history` when those handlers exist), stdout carries frames only, and stderr is bounded diagnostics.

```ts
import { serveProvider } from "../sdk/src/index";

serveProvider({
	createAdapter: (ctx) => new MyAdapter(ctx),
	models: async (ctx) => myCatalog(ctx),
	quota: async (ctx) => myAccounts(ctx),
	history: async (ctx, { days, cutoffMs }) => myHistory(ctx, days, cutoffMs),
});
```

`createAdapter(ctx)` returns a `HarnessAdapter`. `ctx` gives the selected CLI `command`, the host-provided `env`, the workspace `cwd`, a brokered `resolveAttachment(part)` (image bytes come back by `path` plus base64 `data`, `null` when the host cannot supply them) and `pluginMcpServers()` for the session's host-managed MCP servers. Read them at start and resume, never for discovery.

The adapter contract, in `providers/sdk/src/types.ts`, is the published subset of the host's harness types: `start(options)` returns an `AsyncIterable<AdapterEvent>` of item, delta, turn and session events using the seven known item kinds; `prompt`, `cancelTurn`, `respondToApproval` and `setMode` are required; `steer`, `startSelections`, `setConfigOption`, `fork`, `stopBackgroundTask`, `steerSubagent`, `backgroundSubagent`, `discoverModels` and `discoverSessions` are optional and the host treats an absent hook or a `false` result as “not accepted”, never as success. `EventQueue` in the SDK is the small buffered iterable most adapters use to publish events.

## Models, quota and history handlers

The three optional `serveProvider` handlers run in short-lived query workers, separate from any live chat session. Type them with the SDK's wire types so the host's validation accepts the first response:

```ts
import {
	serveProvider,
	type ProviderQuotaAccount,
	type ProviderUsageLogEntry,
} from "../sdk/src/index";

serveProvider<ProviderQuotaAccount, ProviderUsageLogEntry>({
	createAdapter: (ctx) => new MyAdapter(ctx),
	models: async () => ({ models: [], availability: "unknown" }),
	quota: async () => myAccounts(),
	history: async (_ctx, { days, cutoffMs }) => myEntries(days, cutoffMs),
});
```

`models` returns a `ProviderCatalog`: `models` with stable `id` and `label` per model (plus optional `description`, `efforts`, `facets` and `supportsImages`), an optional `defaultModel` and `defaultEffort`, and `availability: "reported"` only when the list came from the provider itself. The manifest's static `models` remain the fallback, so an empty or failed discovery never locks a chat to no models.

`quota` returns `ProviderQuotaAccount[]`, the worker half of the host's `UsageAccount` (`packages/host-service/src/chat-v3/providers/index.ts` validates exactly this shape and drops the whole provider's quota when one account fails it):

| Field | Wire rule |
| --- | --- |
| `credentialKind` | `"subscription"` for plan logins with quota windows, `"api_key"` for pay-per-token billing. |
| `accountKey` | Stable non-empty key for the credential source. The host dedupes accounts and keys UI rows by it, so never reuse it across accounts. |
| `quotaIdentity` | Optional stable identity of the quota owner, or `null`. |
| `sourceLabel` | Where the credential was found, for display (for example `~/.claude`). Required. |
| `label`, `email`, `plan` | Display fields. Send `null` when unknown; `email` and `plan` must be present even when null. |
| `status` | One of `ok`, `token_expired`, `token_stale`, `unavailable`, `signed_out`. Use `statusDetail` for the human-readable reason on non-`ok` rows, else `null`. Never report missing data as `ok` with zero windows. |
| `windows` | Quota windows: stable `id` (for example `five_hour`), `label`, `usedPercent` from 0 to 100, and `resetsAt` as an ISO 8601 string or `null` when the provider gives no reset time. At most 100 windows. |
| `isDefault` | Whether new launches use this account. Required. |
| `fetchedAt` | ISO 8601 fetch time. Required and must parse as a date; the host discards accounts without it. |

Do not send `agent`, `selection`, `creditsBalance` or `extraUsage`: the host stamps `agent` from the manifest id and fills the rest (`selection: null`, `creditsBalance: null`, `extraUsage: null`) because only the host knows the launch profile and the prepaid-credit readers. Dates cross the wire as ISO strings, never as numbers or `Date` objects in the JSON you construct by hand. Declare both the `quota` capability and the `usage` access in the manifest; the host only queries workers that claim both, and a missing quota must never block chat.

`history` returns `ProviderUsageLogEntry[]` for the requested `{ days, cutoffMs }` window: `model`, `timestampMs` at or after `cutoffMs`, `cwd` or `null`, a stable `sessionId`, and the token counters `uncachedInput`, `cachedInput`, `cacheWrite5m`, `cacheWrite1h`, `output` and `reasoningOutput`, with optional `costUsd` and `sessionLabel`. The host stamps `agent` from the manifest id, dedupes by session, time, model and counters, and drops zero-token rows, so send real recorded usage only. Declare the `history` capability and the `usage` access to be queried. The example returns a demo account with daily and weekly windows from `providers/example/src/usage.ts` and an empty, correctly typed history.

## Custom controls, commands and actions

No host code names your provider. Three generic surfaces carry novel behavior, each with a native fallback:

- Session `configOptions` (published in a session event and via `discoverModels`) render as host selects. Each option has a stable opaque `id`, a `label`, an optional `category` (`model`, `thought_level`, `mode`, `fast` keep the native pickers; any other value, such as the example's `tone`, renders as its own control) and a `currentValue`. When the user changes one, the host calls `setConfigOption(configId, value)`; validate the value, publish the refreshed options — including dependent lists, as the example's tone-dependent research depth does — and return `true` only when accepted.
- `availableCommands` in a session event fill the composer's `/` menu. A chosen command arrives as ordinary prompt text (for example `/summarize pricing`), so the adapter decides what it does; the example answers with a tone-aware summary and no host branch.
- Background task actions ride on `session.backgroundTasks` plus the `stopBackgroundTask`, `steerSubagent` and `backgroundSubagent` hooks. Mark `canStop`, `canSteer` and `canBackground` only for tasks that truly accept them, publish the updated task list after every action, and return `false` for unknown ids. The example's `research:` prompt starts such a task.

Approvals and questions use the `approval_request` item kind and `respondToApproval(approvalId, decision)`; keep the readable text on the item itself so the transcript, search and export stay correct when the provider is later removed.

## Plain ACP

When a standard ACP agent is enough, ship only the manifest:

```json
{
	"format": 1,
	"api": 1,
	"id": "example.acp",
	"harness": "example-acp",
	"version": "1.0.0",
	"label": "Example ACP",
	"description": "A standard ACP agent with no Paradev worker code.",
	"publisher": "example",
	"binary": "example-agent",
	"capabilities": ["chat", "resume", "controls"],
	"access": ["workspace", "process", "vendorNetwork"],
	"engine": { "kind": "acp", "args": ["acp"], "protocolVersion": 1 }
}
```

The host drives the ACP session engine itself, including native controls. Reach for a worker when you need vendor-specific stream handling, metadata, usage parsing or custom controls beyond standard ACP.

## Testing a package

Prove the artifact, not the source tree:

1. `bun run providers/build.ts <dir>` and inspect `providers/dist/<id>/`: exactly `provider.json`, `worker.mjs`, and `icon.png` when declared.
2. Copy that folder somewhere with no `node_modules` and no checkout, then run it with Node 22 and a JSON-RPC driver: `hello` must echo the nonce, `start` must publish a session, `prompt` must stream items and a completed turn, and `dispose` must exit cleanly. The example passes this as an installed fixture.
3. Keep fast tests beside the code (`bun test` in the provider folder, `bun test providers/sdk providers/example`) and run the provider's `typecheck` script. A conformance failure in a copied folder is a packaging bug, not a test bug.
4. In this repo, `bun run check:providers` is the packaged-provider gate: verification tests and typecheck, then the full compiled-fixture run in `providers/verification/` against a temporary home. No test needs a vendor account or a live provider call.

Provider signing, catalog trust and per-host install approval live in the host installer, outside this build. A local `providers/dist` folder is a development artifact: install it only through the host's explicit local provider flow, never by copying it into an app bundle by hand.
