---
name: committee
description: Form a committee of two independent Paradev (formerly Superset) chat agents for root cause analysis or a hard plan. Use when the user is stuck or looping, asks for a committee, asks for two reviewers, or needs two fresh views before deciding. Single advisor work, handoffs, and parallel implementation each use their own skill.
argument-hint: the problem for the committee
---

# Paradev committee

Get two independent assessments of the same problem before comparing solutions.

## Choose both reviewers

Once both targets are known, call `subagents_create` twice in parallel in this workspace. Give each reviewer a distinct, stable `commandId` and record their `childSessionId`.

- Honor named reviewers and options. Reuse known IDs and omit unspecified options.
- Resolve unclear configurations with one `subagents_profiles({})` call. Use the chosen `agent` UUIDs. Prefer different providers and mention if both reviewers share one.
- Call `subagents_models({agent})` once per agent with an unresolved model or effort. Use the exact reported IDs for that model.
- Skip auth checks, CLI help and setup lists. If a required tool, option or reviewer is unavailable, explain why and start neither review.

## Send the same neutral brief

Include the question, facts, file paths, constraints and decision to make. Give neither reviewer a preferred answer or the other's findings. End both prompts with the same instruction.

```text
This is analysis only. Do not edit, create, or delete any files. Do not write code.
```

Honor requested modes. Where the choice is open, prefer a known read-only or plan mode. Identify any reviewer limited only by the prompt. If the user requires enforced read-only access, confirm it for both before launch.

## Compare the evidence

Wait for both automatic completion notices. Do not poll. Report pending approvals to the workspace owner. Use `subagents_read` only for missing detail or requested progress.

Keep the first reports separate and attributed. Once both arrive, send specific disputed claims back with `subagents_send`. Follow-ups queue during a turn. Report agreement, remaining disagreements and what evidence would settle them. If one reviewer fails, label the surviving report as partial.
