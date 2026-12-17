---
name: orchestrate
description: Delegate and coordinate coding work with linked Paradev (formerly Superset) chat agents in the current workspace. Use when the user asks to delegate, parallelize, split work across agents, or monitor delegated workers. Second opinions, committee review, handoffs, and single agent workspace work each use their own skill or flow.
argument-hint: the work to split up and coordinate
---

# Paradev orchestration

Delegate work to linked chats in the current workspace. The host binds the parent and workspace. Omit routing IDs. Skip auth checks, CLI help, schema queries and preliminary lists.

## Start ready work

- **Delegate directly** with `subagents_create` when the target is known. Pass `agent`, `prompt` and exact requested options. Omit unspecified options to use defaults.
- **Resolve unclear configurations** with one `subagents_profiles({})` call. Select the appropriate `agent` UUID for each worker.
- **Look up a named model or effort** only if unresolved. Call `subagents_models({agent})` once for that agent. Use exact IDs from the same model entry. Treat unknown catalogs as unverified suggestions.

Reuse known answers. Lookups alone start no workers. Report missing tools or choices and stop. Never silently change provider, model, permissions or workspace.

Track dependencies, worker, `childSessionId` and result per task. Launch independent tasks in parallel with one call per worker. Use a unique `commandId` per intent, reused only for identical retries. Pass completed results to dependent workers.

## Coordinate edits

Workers share the checkout and branch. Assign separate files to parallel writers. Run overlapping edits in sequence. Include the objective, file paths, permitted changes, constraints and checks in each prompt. Preserve unrelated edits.

For analysis, end the brief with this instruction.

```text
This is analysis only. Do not edit, create, or delete any files. Do not write code.
```

Use the requested mode. Otherwise prefer a known read-only or plan mode for reviews. Disclose when only the prompt restricts edits. If enforcement is required, confirm it before dispatch.

## Follow through

Wait for automatic completion notices. Do not poll.

- Recover lost handles with `subagents_list`. Use `subagents_read` once for missing details or requested progress.
- Send follow-ups with `subagents_send`. Busy children queue them without interrupting the turn.
- `subagents_stop` requests cancellation and pauses queued work. Check the outcome. History stays readable.

Each parent can have 8 active children, including starts and queued work, and 20 creates per minute. Maximum depth is 3. Children cannot exceed the parent's permissions. Report refusals and pause dispatch. Only the workspace owner decides approvals.

Verify changes. Report results and blockers per child. Distinguish your checks from worker claims. Leave sessions open unless asked to clean up. Create task records only on request.

## Other routes require an explicit request

Never substitute these commands for a linked request.

- `paradev sessions create --local --workspace ID --agent AGENT --prompt "TASK"` starts an independent chat.
- `paradev terminals create --local --workspace ID` opens a terminal. `paradev agents create` may start a chat or terminal. Check the returned `kind`.
- `paradev workspaces create --local --project ID --name NAME --branch BRANCH` creates an isolated worktree.
