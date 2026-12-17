---
name: agents
description: Short Paradev (formerly Superset) reference for choosing a chat agent, model, effort, and mode, and for telling agent, session, and child IDs apart. Use when delegated work needs a target chosen or confirmed, a model or effort named, or a returned handle explained. Splitting work, second opinions, committee review, and handoffs each use their own skill.
argument-hint: the agent, model, or handle to resolve
---

# Paradev agents

Answer discovery questions without starting a child. The host binds linked tools to this parent and workspace. Omit routing IDs. Skip auth checks, CLI help, schema queries and preliminary lists.

## Choose an agent

If you know the agent and requested options, call `subagents_create` directly. Use a preset ID or configuration UUID. Omit unspecified options for host defaults.

```js
subagents_create({
  agent: "codex",
  prompt: "Review src/router.ts for duplicate dispatches. Cite the relevant lines. Do not edit files.",
  commandId: "review-router-184-7b63e2"
})
```

- **If the configuration is unclear**, call `subagents_profiles({})` once. Compare redacted `items` by `label`, `presetId` and optional `notes`. Use the selected `agent` UUID to distinguish configurations sharing a preset. Check `modes` for a requested `mode` ID.
- **If a model or effort name needs an ID**, call `subagents_models({agent})` once. Optional `query` filters model IDs and labels. Take `model` from `models[].id` and `effort` from that model's `efforts`. Defaults may refer to another model. Check `availability` and treat `unknown` results as unverified suggestions.

Reuse confirmed IDs. If a required tool or exact choice is missing, explain why and stop. Never substitute another provider, session, terminal or workspace. The host enforces the parent's permission ceiling.

## Keep the link

Choose a fresh `commandId` per intent. Reuse it only for an identical retry. `parentSessionId` and `parentItemId` locate the link in the parent journal. Keep `childSessionId` for follow-ups.

- `subagents_send` queues a follow-up if busy. An optional send `commandId` must be a UUID.
- `subagents_list` recovers lost child IDs.
- `subagents_read` returns a journal page. Read once for missing detail or requested progress.
- `subagents_stop` requests cancellation and pauses queued work. Check the outcome. History stays readable.

Wait for the automatic completion notice. Do not poll. The workspace owner handles approvals. Explicitly closing the parent stops linked work.
