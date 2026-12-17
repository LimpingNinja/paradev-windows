---
name: advisor
description: Get one independent second opinion from a linked Paradev (formerly Superset) chat agent while you keep ownership of the task. Use when the user says advisor, second opinion, outside take, or asks what another agent or model thinks while keeping the work with you. Handoffs, committee review, and parallel implementation each use their own skill.
argument-hint: the question or topic for the advisor
---

# Paradev advisor

Get a second opinion from one linked child. You make the final call.

## Pick the advisor

Call `subagents_create` directly in this workspace if you know the target. Honor the user's choices and leave unspecified options at their defaults.

- If the configuration is unclear, call `subagents_profiles({})` once and choose an `agent` UUID. Prefer a different provider when equally suitable.
- Resolve a model or effort name with one `subagents_models({agent})` call only if needed. Use exact IDs from the same model entry.
- Reuse confirmed choices. Skip auth checks, CLI help, schema queries and preliminary lists. If a required tool or choice is unavailable, explain why and stop.

## Ask a focused question

State the decision, assumptions and alternatives. Explain what you ruled out and point to relevant files by path. Ask for a recommendation backed by evidence. If the user names a skill, pass its name and arguments to the advisor. Have the advisor run it if available and flag any missing skill.

End each brief with this instruction.

```text
This is analysis only. Do not edit, create, or delete any files. Do not write code.
```

Honor a requested mode. Otherwise prefer a known read-only or plan mode. Tell the user when the prompt alone limits edits. If the user requires enforcement, launch only with a confirmed read-only mode.

## Weigh the answer

Create the advisor once with a stable `commandId`. Keep `childSessionId` for ongoing advice via `subagents_send`. Follow-ups queue during a turn. Tell the workspace owner about pending approvals. A follow-up cannot grant approval.

Wait for the automatic completion notice. Do not poll. Use `subagents_read` if the answer is incomplete or the user asks for progress. Explain where you agree or disagree and what you verified yourself.
