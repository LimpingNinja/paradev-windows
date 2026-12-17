---
name: handoff
description: Hand the current task to another Paradev (formerly Superset) agent with full context so the receiver owns the next steps. Use when the user says handoff, hand off, hand this to, or asks to transfer ownership to another agent. Second opinions and work splitting under your coordination each use their own skill.
argument-hint: the receiver and any task notes
---

# Paradev handoff

Transfer ownership to a fresh agent. Decide first whether the work must outlive this chat.

## Linked handoff

Use `subagents_create` directly in this workspace when the receiver is known. Explicitly closing the parent stops linked work. Skip auth checks, CLI help, schema queries and preliminary lists.

- Honor the requested agent and mode. Reuse confirmed IDs and omit unspecified options.
- If the configuration is unclear, call `subagents_profiles({})` once and select an `agent` UUID. Resolve any remaining model or effort names with one `subagents_models({agent})` call. Keep each effort with its model.
- If a required tool or requested choice is missing, explain why and stop. Never change the target or permissions to bypass a refusal.

## Write a brief the receiver can act on

1. State the objective, constraints and permitted edits. Keep investigation-only tasks read-only.
2. Identify relevant files, current changes, decisions and failed attempts. Explain why each matters.
3. Give the next step, acceptance checks and remaining uncertainties.

For reviews, forbid edits in the prompt. Prefer a known read-only or plan mode unless the user specified a mode. Say when the prompt alone limits edits. If enforcement is required, confirm it first.

Send the brief once with a stable `commandId`. Return `childSessionId` and `parentItemId` immediately. Explain what closing the parent does. Completion arrives automatically. Do not poll. Leave approvals to the workspace owner.

## Independent handoff

Start an independent chat only with explicit agreement. It can outlive the parent. Select an isolated workspace only on request. For a local chat, replace the placeholders.

```sh
paradev sessions create --local --workspace WORKSPACE_ID --agent AGENT_ID --prompt "BRIEF"
```

Preserve all requested options. Return the workspace and session IDs. Progress appears in that chat. The parent receives no completion notice. Create a task record only if requested.
