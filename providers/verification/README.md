# Provider verification

Reproducible end-to-end checks for the packaged `example.studio` provider and a
plain-ACP fixture. The artifact under test is built and packed unsigned inside
disposable scratch (via the same `providers/build.ts` machinery as `--pack`),
then installed into a temporary home before anything runs, so shared build
output races cannot tear the fixture. No vendor CLI, account, paid prompt,
production data, commits, or user profile is touched.

## Run

Use Bun from the repo root, with dependencies already installed there
(`bun install`). The host runtime (`process.execPath`) is always checked.
Two optional extra runtimes run only when their variable is set:

- `PROBE_NODE`: path to a Node 22 executable.
- `PROBE_ELECTRON`: path to the desktop app executable, run as Node
  (`ELECTRON_RUN_AS_NODE=1`).

An unset probe is recorded as skipped. A set probe whose path does not
exist fails the run, so a typo cannot look like a passed runtime check.

```sh
bun run check:providers                              # root gate: fast tests + typecheck + full compiled-fixture run
bun run --cwd providers/verification verify          # full compiled-fixture run only (builds in scratch, exits non-zero on any failure)
bun test providers/verification/verification.test.ts # fast store checks only (seconds; builds its fixture in scratch, needs no providers/dist)
```

Exit code is non-zero when any check fails, and a failed build fails loudly
with no evidence summary. The fast suite above is not the compiled-fixture
gate: the host-service lifecycle test skips itself when `providers/dist` is
absent, so `check:providers` (which builds the fixture in scratch first) is
the reproducible gate for the real packaged lifecycle. `PROVIDER_VERIFICATION_EVIDENCE`
overrides the evidence path; `PROVIDER_VERIFICATION_KEEP=1` keeps the scratch
home (its database handles release when the process exits, so cleanup may be
deferred with a warning on Windows).

## What `run.ts` proves

- Store: dist copy re-verifies to the pack digest; the unsigned pack verifies
  without running code; staging without local approval and managing an unknown
  provider id are refused; install activates exactly the staged digest inside
  the temp home.
- Trust and guards: a temporary Ed25519 test key (generated in scratch, private
  key deleted right after signing) signs the real pack; staging is refused
  before its public key is trusted and succeeds after, with the installed
  files re-verifying. Changes under a stale `expectedActiveDigest` consent
  (wrong digest, or none where one runs) are refused and change nothing, while
  correct consent applies. Failed rollbacks — no previous version, unstaged
  target, stale consent, revoked target — leave the active version unchanged.
- Worker: the installed `worker.mjs` runs under the host runtime, and
  under Node 22 (`PROBE_NODE`) and Electron-as-Node (`PROBE_ELECTRON`)
  when those probes are set — models, quota,
  typed-empty history, prompt replies, dependent controls (`tone` → `depth`,
  invalid values refused), mode/model switches, steer accept/refuse, slash
  commands, background-task start/steer/background/stop, fork, selections,
  discovery, resume on the same native id, and a clean process exit.
- Host: unknown provider/harness stay absent; registration publishes a ready
  descriptor (no install dir or engine leaked) and reconciles a managed agent
  config; a foreign profile cannot launch the harness; models and quota come
  through short-lived workers with host caching; a live session takes dynamic
  controls and background tasks through the host journal; disable blocks new
  starts while the live session keeps answering and releases its lease; a
  1.0.1 update (built in scratch) serves new sessions while the 1.0.0 session
  finishes on its pinned digest; rollback by target digest with
  `expectedActiveDigest`; restart keeps the journal and quietly restores the
  native session without replaying replies; removal keeps the transcript and
  an unavailable descriptor across a second restart; reinstall restores chat;
  an unfamiliar plain-ACP fixture installs, chats, survives disable live, and
  removes cleanly.

Rollback note: `manageProvider` rollback takes the digest to roll back *to*
(repeating the active digest changes nothing); pass the previous digest, or
empty for the recorded previous version.

## Layout

- `run.ts` — entry point and evidence summary.
- `lib/context.ts` — scratch/home layout, artifact copy, runtime discovery.
- `lib/storePhase.ts` — pack verification, staging, install, 1.0.1 update build.
- `lib/guardPhase.ts` — signed-pack roundtrip (scratch test key), stale-consent guard, failed rollbacks.
- `lib/workerPhase.ts` — installed-worker protocol checks per runtime.
- `lib/hostPhase.ts` — host registry, live sessions, lifecycle, ACP fixture.
- `lib/evidence.ts` — check recording (`pass` / `fail` / `expected-failure`).
- `verification.test.ts` — fast store checks for `bun test` (no live sessions).
- `delegation/` — standalone cross-provider subagent delegation check. It is
  not part of `check:providers`; run it on its own with
  `bun run providers/verification/delegation/run.ts`.
