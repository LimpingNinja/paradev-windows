import { describe, expect, test } from "bun:test";
import type { SessionSnapshot } from "@superset/chat/core";
import type {
	ApprovalRequest,
	BackgroundTask,
	Item,
	ToolCall,
} from "@superset/chat/protocol";
import type { LinkedSubagent } from "../../../../utils/linkedSubagents";
import {
	buildSubagentRows,
	isFinishedSubagentRow,
	summarizeSubagentRows,
} from "./subagentRows";

const call = (overrides: Partial<ToolCall> = {}): ToolCall => ({
	id: "call-1",
	kind: "tool_call",
	startedAtMs: 1,
	title: "Explore",
	toolKind: "other",
	toolName: "subagent",
	status: "running",
	content: [],
	subagent: true,
	...overrides,
});

const linkedCall = (overrides: Partial<ToolCall> = {}): ToolCall =>
	call({ id: "call-linked", toolName: "paradev_subagent", ...overrides });

const child = (overrides: Partial<LinkedSubagent> = {}): LinkedSubagent => ({
	childSessionId: "child-1",
	parentSessionId: "parent-1",
	parentItemId: "call-linked",
	title: "Billing review",
	agent: "codex",
	status: "running",
	...overrides,
});

const itemsOf = (...items: Item[]): SessionSnapshot["items"] =>
	new Map(items.map((item) => [item.id, { item, turnId: "t1" }]));

const build = (input: Partial<Parameters<typeof buildSubagentRows>[0]>) =>
	buildSubagentRows({
		items: undefined,
		backgroundTasks: undefined,
		linked: undefined,
		approvals: undefined,
		...input,
	});

describe("buildSubagentRows native rows", () => {
	test("lists a direct child from an earlier turn after it finished", () => {
		const rows = build({
			items: itemsOf(call({ status: "completed" })),
		});
		expect(rows).toMatchObject([{ kind: "native", status: "finished" }]);
		expect(rows[0] && isFinishedSubagentRow(rows[0])).toBe(true);
	});

	test("nested children fold into their direct parent's count", () => {
		const rows = build({
			items: itemsOf(
				call(),
				call({ id: "call-2", parentItemId: "call-1", title: "Nested" }),
			),
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ kind: "native", nested: 1 });
	});

	test("a pending approval under a child marks it needs input", () => {
		const approval: ApprovalRequest = {
			id: "approval-1",
			kind: "approval_request",
			startedAtMs: 2,
			parentItemId: "call-1",
			targetItemId: null,
			title: "Run command",
			status: "pending",
		};
		const rows = build({ items: itemsOf(call()), approvals: [approval] });
		expect(rows[0]?.status).toBe("needs_input");
		expect(rows[0] && isFinishedSubagentRow(rows[0])).toBe(false);
	});

	test("a running background task with no item yet still lists", () => {
		const task: BackgroundTask = {
			id: "task-1",
			kind: "subagent",
			name: "Plan",
			canStop: true,
			startedAtMs: 5,
		};
		const rows = build({ backgroundTasks: [task] });
		expect(rows).toMatchObject([
			{ kind: "native", name: "Plan", status: "running", canStop: true },
		]);
	});
});

describe("buildSubagentRows linked rows", () => {
	test("a paradev call shows once, as its linked child", () => {
		const rows = build({
			items: itemsOf(linkedCall()),
			linked: [child()],
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			kind: "linked",
			name: "Billing review",
			model: "codex",
			status: "running",
		});
	});

	test("an archived child drops out and its call stays hidden", () => {
		const rows = build({
			items: itemsOf(linkedCall({ status: "completed" })),
			linked: [child({ status: "completed", archived: true })],
		});
		expect(rows).toHaveLength(0);
	});

	test("a detached or unlinked paradev call never becomes native", () => {
		const rows = build({
			items: itemsOf(linkedCall({ status: "completed" })),
			linked: [],
		});
		expect(rows).toHaveLength(0);
	});

	test("a repeated child on refetch lists once", () => {
		const rows = build({
			items: itemsOf(linkedCall()),
			linked: [child(), child({ parentItemId: "call-other" })],
		});
		expect(rows).toHaveLength(1);
	});

	test("needs input outranks the host status and sorts first", () => {
		const rows = build({
			items: itemsOf(call(), linkedCall()),
			linked: [child({ needsInput: true, modelId: "gpt-5" })],
		});
		expect(rows[0]).toMatchObject({
			kind: "linked",
			status: "needs_input",
			model: "gpt-5",
		});
		expect(summarizeSubagentRows(rows)).toEqual([
			{ status: "needs_input", count: 1 },
			{ status: "running", count: 1 },
		]);
	});
});

describe("summarizeSubagentRows", () => {
	test("a settled fan-out has no segments", () => {
		const rows = build({ items: itemsOf(call({ status: "completed" })) });
		expect(summarizeSubagentRows(rows)).toEqual([]);
	});
});
