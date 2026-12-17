import { describe, expect, test } from "bun:test";
import type { ToolCall } from "@superset/chat/protocol";
import {
	asLinkedSubagent,
	indexLinkedSubagents,
	isParadevSubagentCall,
	linkedPresetId,
	linkedSubagentTone,
} from "./linkedSubagents";

const call = (overrides: Partial<ToolCall> = {}): ToolCall => ({
	id: "call-1",
	kind: "tool_call",
	startedAtMs: 1,
	title: "Review",
	toolKind: "other",
	toolName: "paradev_subagent",
	status: "running",
	content: [],
	subagent: true,
	...overrides,
});

const linked = {
	childSessionId: "child-1",
	parentSessionId: "parent-1",
	parentItemId: "call-1",
	title: "Billing review",
	agent: "codex",
	status: "running",
};

describe("isParadevSubagentCall", () => {
	test("matches only the host delegation tool", () => {
		expect(isParadevSubagentCall(call())).toBe(true);
		expect(isParadevSubagentCall(call({ toolName: "subagent" }))).toBe(false);
		expect(isParadevSubagentCall(call({ toolName: "task" }))).toBe(false);
	});
});

describe("indexLinkedSubagents", () => {
	test("matches a child by its parent item id", () => {
		const index = indexLinkedSubagents([linked]);
		expect(index.get("call-1")).toEqual(linked);
		expect(index.get("other-call")).toBeUndefined();
	});

	test("drops entries that cannot be matched safely", () => {
		const index = indexLinkedSubagents([
			null,
			"child",
			{ childSessionId: "child-2" },
			{ ...linked, parentItemId: "" },
			{ ...linked, childSessionId: 42 },
		]);
		expect(index.size).toBe(0);
	});

	test("keeps the first entry when the host repeats an item id", () => {
		const index = indexLinkedSubagents([
			linked,
			{ ...linked, childSessionId: "child-2", title: "Later copy" },
		]);
		expect(index.get("call-1")?.childSessionId).toBe("child-1");
	});

	test("an empty or missing list links nothing", () => {
		expect(indexLinkedSubagents([]).size).toBe(0);
		expect(indexLinkedSubagents(undefined).size).toBe(0);
	});
});

describe("asLinkedSubagent", () => {
	test("keeps only the contract fields", () => {
		expect(asLinkedSubagent({ ...linked, secret: "nope" })).toEqual(linked);
	});

	test("keeps preset and config apart when the host names both", () => {
		const parsed = asLinkedSubagent({
			...linked,
			agent: "3f6b2f10-4f6a-4f3a-9f0a-2f6d1a5c8e21",
			presetId: "codex",
			agentConfigId: "config-b",
		});
		expect(parsed).toMatchObject({
			agent: "3f6b2f10-4f6a-4f3a-9f0a-2f6d1a5c8e21",
			presetId: "codex",
			agentConfigId: "config-b",
		});
		expect(parsed && linkedPresetId(parsed)).toBe("codex");
	});

	test("keeps the management fields a newer host sends", () => {
		expect(
			asLinkedSubagent({
				...linked,
				needsInput: true,
				archived: false,
				modelId: "gpt-5",
				canManage: true,
			}),
		).toMatchObject({ needsInput: true, modelId: "gpt-5", canManage: true });
		expect(
			asLinkedSubagent({ ...linked, needsInput: "yes", canManage: 1 }),
		).toEqual(linked);
	});

	test("empty or missing preset and config stay absent", () => {
		const parsed = asLinkedSubagent({
			...linked,
			presetId: "",
			agentConfigId: 42,
		});
		expect(parsed?.presetId).toBeUndefined();
		expect(parsed?.agentConfigId).toBeUndefined();
		expect(parsed && linkedPresetId(parsed)).toBe("codex");
	});
});

describe("linkedSubagentTone", () => {
	test("reads host statuses", () => {
		expect(linkedSubagentTone("running")).toBe("running");
		expect(linkedSubagentTone("in_progress")).toBe("running");
		expect(linkedSubagentTone("Queued")).toBe("running");
		expect(linkedSubagentTone("failed")).toBe("failed");
		expect(linkedSubagentTone("cancelled")).toBe("stopped");
		expect(linkedSubagentTone("completed")).toBe("finished");
		expect(linkedSubagentTone("idle")).toBe("finished");
		expect(linkedSubagentTone("")).toBe("finished");
	});
});
