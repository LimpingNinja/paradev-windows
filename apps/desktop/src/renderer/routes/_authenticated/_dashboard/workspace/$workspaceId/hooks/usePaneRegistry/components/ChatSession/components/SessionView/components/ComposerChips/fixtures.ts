import type { SessionSnapshot } from "@superset/chat/core";
import type { BackgroundTask, Item, ToolCall } from "@superset/chat/protocol";
import type { LinkedSubagent } from "../../../../utils/linkedSubagents";

export const NOW = new Date("2026-12-04T20:00:00.000Z").getTime();

export const LONG_NAME =
	"Review every settings page for layout problems at narrow widths and list them";
export const UNBROKEN_NAME =
	"bun-run-test-packages-chat-ui-src-components-PromptInput-PromptInput-test-tsx";

export const task = (
	id: string,
	overrides: Partial<BackgroundTask> = {},
): BackgroundTask => ({
	id,
	kind: "subagent",
	name: "Explore",
	canStop: true,
	startedAtMs: NOW - 3 * 60_000,
	...overrides,
});

export const SUBAGENTS: BackgroundTask[] = [
	task("sub-1", { name: "Explore", detail: "Reading packages/chat/src" }),
	task("sub-2", {
		name: "Plan",
		detail: "Writing the plan",
		startedAtMs: NOW - 45_000,
	}),
];

export const SHELLS: BackgroundTask[] = [
	task("shell-1", {
		kind: "process",
		name: "bun run dev",
		canBackground: true,
		startedAtMs: NOW - 20 * 60_000,
	}),
];

const nativeCall = (overrides: Partial<ToolCall>): ToolCall => ({
	id: "call-native",
	kind: "tool_call",
	startedAtMs: NOW - 12 * 60_000,
	title: "Explore the billing router",
	toolKind: "other",
	toolName: "subagent",
	status: "completed",
	content: [],
	subagent: true,
	...overrides,
});

export const NATIVE_ITEMS: SessionSnapshot["items"] = new Map(
	(
		[
			nativeCall({}),
			nativeCall({
				id: "call-linked",
				title: "Review the invoice export",
				toolName: "paradev_subagent",
				status: "running",
				startedAtMs: NOW - 4 * 60_000,
			}),
		] as Item[]
	).map((item) => [item.id, { item, turnId: "turn-1" }]),
);

export const LINKED_CHILDREN: LinkedSubagent[] = [
	{
		childSessionId: "child-invoice",
		parentSessionId: "session-1",
		parentItemId: "call-linked",
		title: "Review the invoice export",
		agent: "codex",
		presetId: "codex",
		status: "running",
		needsInput: true,
		modelId: "gpt-5",
		canManage: true,
	},
];

export const MANY_TASKS: BackgroundTask[] = Array.from(
	{ length: 14 },
	(_, index) =>
		task(`many-${index}`, {
			kind: index % 3 === 0 ? "process" : "subagent",
			name: index % 2 ? LONG_NAME : UNBROKEN_NAME,
			startedAtMs: NOW - (index + 1) * 60_000,
		}),
);
