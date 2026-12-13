import { describe, expect, test } from "bun:test";
import { devinChildEvent, devinHooks } from "./hooks";

describe("devinHooks mid-turn prompts", () => {
	test("reads the capability from agent _meta only when exactly true", () => {
		expect(
			devinHooks.midTurnPrompts?.({
				_meta: { "cognition.ai/midTurnPrompts": true },
			}),
		).toBe(true);
		expect(devinHooks.midTurnPrompts?.({ _meta: {} })).toBe(false);
		expect(devinHooks.midTurnPrompts?.({})).toBe(false);
		expect(
			devinHooks.midTurnPrompts?.({
				_meta: { "cognition.ai/midTurnPrompts": "yes" },
			}),
		).toBe(false);
	});
});

describe("devinChildEvent", () => {
	test("maps a started subagent under the root session", () => {
		expect(
			devinChildEvent({
				sessionUpdate: "agent_message_chunk",
				_meta: {
					"cognition.ai/subagent_started": {
						agentId: "a1",
						title: "Explore",
						task: "read the code",
					},
					"cognition.ai/subagent_context": { parentAgentId: "root" },
				},
			}),
		).toEqual({
			kind: "started",
			childId: "devin:a1",
			title: "Explore",
			task: "read the code",
		});
	});

	test("maps a nested start to its parent child", () => {
		expect(
			devinChildEvent({
				sessionUpdate: "agent_message_chunk",
				_meta: {
					"cognition.ai/subagent_started": { agentId: "a2" },
					"cognition.ai/subagent_context": { parentAgentId: "a1" },
				},
			}),
		).toEqual({
			kind: "started",
			childId: "devin:a2",
			parentChildId: "devin:a1",
		});
	});

	test("maps completion with its summary and outcome", () => {
		expect(
			devinChildEvent({
				sessionUpdate: "agent_message_chunk",
				_meta: {
					"cognition.ai/subagent_completed": {
						agentId: "a1",
						success: false,
						summary: "failed to build",
					},
				},
			}),
		).toEqual({
			kind: "completed",
			childId: "devin:a1",
			success: false,
			summary: "failed to build",
		});
	});

	test("routes plain activity to the owning child, and ignores root activity", () => {
		expect(
			devinChildEvent({
				sessionUpdate: "tool_call",
				_meta: {
					"cognition.ai/subagent_context": { parentAgentId: "a1" },
				},
			}),
		).toEqual({ kind: "activity", childId: "devin:a1" });
		expect(
			devinChildEvent({
				sessionUpdate: "tool_call",
				_meta: {
					"cognition.ai/subagent_context": { parentAgentId: "root" },
				},
			}),
		).toBeUndefined();
		expect(devinChildEvent({ sessionUpdate: "tool_call" })).toBeUndefined();
	});
});

describe("devinHooks metadata readers", () => {
	test("reads per-model image support and leaves unknown models alone", () => {
		expect(
			devinHooks.modelSupportsImages?.({
				value: "text-only",
				_meta: { "cognition.ai/supportsImages": false },
			}),
		).toBe(false);
		expect(
			devinHooks.modelSupportsImages?.({ value: "vision", _meta: {} }),
		).toBeUndefined();
	});

	test("reads the editable command as an approval title fallback", () => {
		expect(
			devinHooks.approvalTitle?.({
				_meta: { "cognition.ai/editableCommand": "rm -rf build" },
			}),
		).toBe("rm -rf build");
		expect(devinHooks.approvalTitle?.({})).toBeUndefined();
		expect(devinHooks.approvalTitle?.(null)).toBeUndefined();
	});

	test("reads the inference tool name", () => {
		expect(
			devinHooks.toolName?.({
				_meta: { "cognition.ai/inferenceToolName": "exec" },
			}),
		).toBe("exec");
		expect(devinHooks.toolName?.({ _meta: {} })).toBeUndefined();
	});

	test("marks only fused pair ids as exact start options", () => {
		expect(
			devinHooks.exactStartOption?.(
				"fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
			),
		).toBe(true);
		expect(devinHooks.exactStartOption?.("swe-2-1-medium")).toBe(false);
	});
});
