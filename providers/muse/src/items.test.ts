import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import type { Item } from "../../../packages/chat/src/protocol";
import { itemSchema } from "../../../packages/chat/src/protocol";
import type { AdapterEvent } from "../../../packages/chat-runtime/src/harness/types";
import type { MuseItemsOptions } from "./items";
import { MuseItems } from "./items";

const TURN = "turn-1";

function make(options: MuseItemsOptions = {}): MuseItems {
	return new MuseItems({ now: () => 1000, ...options });
}

function wire(partial: Record<string, unknown>): Record<string, unknown> {
	return { revision: 1, status: "inProgress", ...partial };
}

function frame(item: Record<string, unknown>): Record<string, unknown> {
	return { item, sessionId: "session-1", viewCursor: "v1" };
}

function onlyItem(events: AdapterEvent[]): Item {
	expect(events).toHaveLength(1);
	const [event] = events;
	if (event?.kind !== "item") throw new Error("expected an item event");
	return event.item;
}

function itemOf(events: AdapterEvent[], id: string): Item {
	const found = events.find(
		(event) => event.kind === "item" && event.item.id === id,
	);
	if (found?.kind !== "item") throw new Error(`no item ${id}`);
	return found.item;
}

describe("MuseItems", () => {
	it("streams agent text through started, deltas and completed", () => {
		const items = make();
		const started = items.map(
			"item/started",
			frame(wire({ itemId: "m1", kind: "agentMessage", text: "" })),
			TURN,
		);
		expect(onlyItem(started)).toMatchObject({
			id: "m1",
			kind: "agent_message",
			text: "",
			agentMessageId: "m1",
		});
		expect(started[0]).toMatchObject({ turnId: TURN });

		const first = items.map("item/delta", { itemId: "m1", delta: "Hel" }, TURN);
		const second = items.map(
			"item/delta",
			{ itemId: "m1", delta: "lo", field: "text" },
			TURN,
		);
		expect(first).toEqual([
			{ kind: "delta", delta: { type: "text", itemId: "m1", append: "Hel" } },
		]);
		expect(second).toEqual([
			{ kind: "delta", delta: { type: "text", itemId: "m1", append: "lo" } },
		]);

		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "m1",
					kind: "agentMessage",
					status: "completed",
					revision: 2,
					text: "Hello",
				}),
			),
			TURN,
		);
		const item = onlyItem(done);
		expect(item).toMatchObject({ kind: "agent_message", text: "Hello" });
		expect(item.completedAtMs).toBeGreaterThanOrEqual(item.startedAtMs);
		expect(items.map("item/delta", { itemId: "m1", delta: "!" }, TURN)).toEqual(
			[],
		);
	});

	it("accepts a completed item it never saw started", () => {
		const items = make();
		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "m9",
					kind: "agentMessage",
					status: "completed",
					text: "One shot",
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			id: "m9",
			kind: "agent_message",
			text: "One shot",
		});
	});

	it("drops a replayed revision on the same instance and replays after reset", () => {
		const items = make();
		const started = frame(
			wire({ itemId: "m1", kind: "agentMessage", text: "" }),
		);
		const completed = frame(
			wire({
				itemId: "m1",
				kind: "agentMessage",
				status: "completed",
				revision: 2,
				text: "Done",
			}),
		);
		expect(items.map("item/started", started, TURN)).toHaveLength(1);
		expect(items.map("item/completed", completed, TURN)).toHaveLength(1);
		expect(items.map("item/started", started, TURN)).toEqual([]);
		expect(items.map("item/completed", completed, TURN)).toEqual([]);
		expect(
			items.map(
				"item/updated",
				frame(
					wire({
						itemId: "m1",
						kind: "agentMessage",
						status: "completed",
						revision: 2,
						text: "Done",
					}),
				),
				TURN,
			),
		).toEqual([]);

		items.reset();
		expect(items.map("item/started", started, TURN)).toHaveLength(1);
		expect(items.map("item/completed", completed, TURN)).toHaveLength(1);
	});

	it("streams reasoning summary parts with a break between parts", () => {
		const items = make();
		items.map(
			"item/started",
			frame(wire({ itemId: "r1", kind: "reasoning", summary: [] })),
			TURN,
		);
		const first = items.map(
			"item/delta",
			{ itemId: "r1", delta: "Think", field: "summary.0" },
			TURN,
		);
		const second = items.map(
			"item/delta",
			{ itemId: "r1", delta: "More", field: "summary.1" },
			TURN,
		);
		expect(first).toEqual([
			{
				kind: "delta",
				delta: { type: "text", itemId: "r1", append: "Think" },
			},
		]);
		expect(second).toEqual([
			{
				kind: "delta",
				delta: { type: "text", itemId: "r1", append: "\n\nMore" },
			},
		]);

		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "r1",
					kind: "reasoning",
					status: "completed",
					revision: 2,
					summary: ["Think", "More"],
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			kind: "reasoning",
			text: "Think\n\nMore",
			summary: "Think\n\nMore",
		});
	});

	it("uses raw reasoning text at completion and keeps the summary", () => {
		const items = make();
		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "r2",
					kind: "reasoning",
					status: "completed",
					text: "raw thought",
					summary: ["short form"],
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			kind: "reasoning",
			text: "raw thought",
			summary: "short form",
		});
	});

	it("maps a shell tool call with streamed terminal output", () => {
		const items = make();
		const args = JSON.stringify({
			command: "Get-Date",
			description: "Shows the date",
		});
		const started = items.map(
			"item/started",
			frame(
				wire({
					itemId: "t1",
					kind: "toolCall",
					tool: "muse.powershell",
					args,
					callId: "call-1",
					visibleOutput: "",
				}),
			),
			TURN,
		);
		expect(onlyItem(started)).toMatchObject({
			id: "t1",
			kind: "tool_call",
			title: "Shows the date",
			toolKind: "execute",
			toolName: "muse.powershell",
			status: "running",
			content: [{ type: "terminal", command: "Get-Date", output: "" }],
			rawInput: { command: "Get-Date", description: "Shows the date" },
		});

		const delta = items.map(
			"item/delta",
			{ itemId: "t1", delta: "today\n", field: "output" },
			TURN,
		);
		expect(delta).toEqual([
			{
				kind: "delta",
				delta: { type: "terminal", itemId: "t1", append: "today\n" },
			},
		]);

		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "t1",
					kind: "toolCall",
					status: "completed",
					revision: 2,
					tool: "muse.powershell",
					args,
					callId: "call-1",
					visibleOutput: "today\n",
					approvalId: "ap-1",
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			kind: "tool_call",
			status: "completed",
			content: [{ type: "terminal", command: "Get-Date", output: "today\n" }],
			rawOutput: { callId: "call-1", approvalId: "ap-1" },
		});
	});

	it("picks the display label for the call state", () => {
		const items = make();
		const displayLabel = {
			active: "Setting up the thing",
			done: "Set up the thing",
			neutral: "Thing setup",
		};
		const started = items.map(
			"item/started",
			frame(
				wire({
					itemId: "t2",
					kind: "toolCall",
					tool: "setup_thing",
					args: "{}",
					displayLabel,
				}),
			),
			TURN,
		);
		expect(onlyItem(started)).toMatchObject({
			title: "Setting up the thing",
		});
		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "t2",
					kind: "toolCall",
					status: "failed",
					revision: 2,
					tool: "setup_thing",
					args: "{}",
					displayLabel,
					failureReason: "boom",
					visibleOutput: "",
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			title: "Thing setup",
			status: "failed",
		});
	});

	it("maps file edits with patch refs and writes with a diff", () => {
		const cwd = join(import.meta.dir, "repo");
		const items = make({ cwd });
		const edit = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "e1",
					kind: "toolCall",
					status: "completed",
					tool: "muse.edit_file",
					args: JSON.stringify({
						path: join(cwd, "src", "a.ts"),
						find: "old",
						replace: "new",
					}),
					visibleOutput: "edited",
					patchRef: { id: "patch-1", uri: "muse://patch-1" },
					patchSummary: { files: 1, added: 3, removed: 1 },
				}),
			),
			TURN,
		);
		expect(onlyItem(edit)).toMatchObject({
			kind: "tool_call",
			toolKind: "edit",
			toolName: "muse.edit_file",
			status: "completed",
			locations: [{ path: join("src", "a.ts") }],
			content: [{ type: "text", text: "edited" }],
			rawOutput: {
				patchRef: { id: "patch-1" },
				patchSummary: { files: 1, added: 3, removed: 1 },
			},
		});

		const written = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "e2",
					kind: "toolCall",
					status: "completed",
					tool: "muse.write_file",
					args: JSON.stringify({
						path: "notes.md",
						content: "hello\n",
					}),
					visibleOutput: "",
				}),
			),
			TURN,
		);
		expect(onlyItem(written)).toMatchObject({
			kind: "tool_call",
			toolKind: "edit",
			content: [
				{
					type: "diff",
					path: "notes.md",
					oldText: null,
					newText: "hello\n",
				},
			],
			locations: [{ path: "notes.md" }],
		});
	});

	it("maps reads with locations, line and image attachments", () => {
		const items = make();
		const read = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "r9",
					kind: "toolCall",
					status: "completed",
					tool: "muse.read_file",
					args: JSON.stringify({ path: "pic.png", offset: 3 }),
					visibleOutput: "",
					modelVisibleContent: [
						{
							type: "image",
							mediaType: "image/png",
							path: "pic.png",
							width: 10,
							height: 20,
						},
					],
				}),
			),
			TURN,
		);
		expect(onlyItem(read)).toMatchObject({
			kind: "tool_call",
			toolKind: "read",
			locations: [{ path: "pic.png", line: 3 }],
			attachments: [{ type: "image", path: "pic.png", mimeType: "image/png" }],
		});
	});

	it("splits MCP tool names into server and tool", () => {
		const items = make();
		const dotted = items.map(
			"item/started",
			frame(
				wire({
					itemId: "x1",
					kind: "toolCall",
					tool: "mcp__example_mcp.Screenshot",
					args: "{}",
				}),
			),
			TURN,
		);
		expect(onlyItem(dotted)).toMatchObject({
			kind: "tool_call",
			title: "Screenshot (example_mcp)",
			mcpServer: { name: "example_mcp", tool: "Screenshot" },
		});
		const underscored = items.map(
			"item/started",
			frame(
				wire({
					itemId: "x2",
					kind: "toolCall",
					tool: "mcp__panel__panel_list",
					args: "{}",
				}),
			),
			TURN,
		);
		expect(onlyItem(underscored)).toMatchObject({
			mcpServer: { name: "panel", tool: "panel_list" },
		});
		const spawn = items.map(
			"item/started",
			frame(
				wire({
					itemId: "x3",
					kind: "toolCall",
					tool: "muse.subagent_spawn",
					args: JSON.stringify({
						role: "reviewer",
						objective: "Review the patch",
					}),
				}),
			),
			TURN,
		);
		expect(onlyItem(spawn)).toMatchObject({
			kind: "tool_call",
			toolKind: "think",
			title: "Review the patch",
		});
	});

	it("maps terminal tool statuses", () => {
		const items = make();
		const cases: Array<[string, string, Record<string, unknown>]> = [
			["s1", "completed", {}],
			["s2", "failed", {}],
			["s3", "timedOut", {}],
			["s4", "cancelled", {}],
			["s5", "rejected", {}],
			["s6", "someNewState", { failureReason: "bad" }],
			["s7", "someNewState", {}],
		];
		const expected = [
			"completed",
			"failed",
			"failed",
			"canceled",
			"declined",
			"failed",
			"completed",
		];
		const seen = cases.map(([itemId, status, extra]) => {
			const done = items.map(
				"item/completed",
				frame(
					wire({
						itemId,
						kind: "toolCall",
						status,
						tool: "noop",
						args: "{}",
						...extra,
					}),
				),
				TURN,
			);
			const item = onlyItem(done);
			return item.kind === "tool_call" ? item.status : item.kind;
		});
		expect(seen).toEqual(expected);
	});

	it("maps a subagent run with child ids and lifecycle", () => {
		const items = make();
		const started = items.map(
			"item/started",
			frame(
				wire({
					itemId: "sub-item-1",
					kind: "subagent",
					subagentId: "child-1",
					childSessionId: "child-session-1",
					agentPath: "team/reviewer",
					role: "reviewer",
					objective: "Review the change",
					depth: 1,
					controlStatus: "running",
				}),
			),
			TURN,
		);
		expect(onlyItem(started)).toMatchObject({
			id: "sub-item-1",
			kind: "tool_call",
			toolName: "subagent",
			title: "reviewer",
			status: "running",
			subagent: true,
			subagentStatus: "running",
			canSteer: true,
			canStop: true,
			content: [{ type: "text", text: "Review the change" }],
			rawInput: {
				subagentId: "child-1",
				childSessionId: "child-session-1",
				controlStatus: "running",
			},
		});
		expect(items.childOf("sub-item-1")).toEqual({
			subagentId: "child-1",
			childSessionId: "child-session-1",
		});
		expect(items.itemIdForChildSession("child-session-1")).toBe("sub-item-1");

		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "sub-item-1",
					kind: "subagent",
					status: "completed",
					revision: 3,
					subagentId: "child-1",
					childSessionId: "child-session-1",
					role: "reviewer",
					objective: "Review the change",
					controlStatus: "closed",
					durationMs: 4200,
					result: {
						summary: "Found two issues",
						artifactRefs: [],
						evidenceRefs: [],
					},
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			kind: "tool_call",
			status: "completed",
			subagentStatus: "idle",
			canSteer: false,
			canStop: false,
			content: [
				{ type: "text", text: "Review the change" },
				{ type: "text", text: "Found two issues" },
			],
			rawOutput: {
				durationMs: 4200,
				result: { summary: "Found two issues" },
			},
		});
	});

	it("nests child subagents under their parent and under a workflow", () => {
		const items = make();
		items.map(
			"item/started",
			frame(
				wire({
					itemId: "parent-item",
					kind: "subagent",
					subagentId: "parent-1",
					role: "lead",
					objective: "Lead",
				}),
			),
			TURN,
		);
		const nested = items.map(
			"item/started",
			frame(
				wire({
					itemId: "grand-item",
					kind: "subagent",
					subagentId: "grand-1",
					parentSubagentId: "parent-1",
					role: "helper",
					objective: "Help",
				}),
			),
			TURN,
		);
		expect(onlyItem(nested)).toMatchObject({
			id: "grand-item",
			parentItemId: "parent-item",
			subagent: true,
		});

		const flow = items.map(
			"item/started",
			frame(
				wire({
					itemId: "flow-item",
					kind: "workflow",
					workflowRunId: "run-1",
					entryId: "audit-flow",
					children: [
						{
							childId: "wc-1",
							attempt: 1,
							status: "running",
							label: "Scan",
						},
					],
				}),
			),
			TURN,
		);
		expect(onlyItem(flow)).toMatchObject({
			id: "flow-item",
			kind: "tool_call",
			toolName: "workflow",
			title: "audit-flow",
			subagent: true,
			content: [{ type: "text", text: "Scan (attempt 1) — running" }],
			rawInput: { workflowRunId: "run-1", entryId: "audit-flow" },
		});

		const flowChild = items.map(
			"item/started",
			frame(
				wire({
					itemId: "flow-child-item",
					kind: "subagent",
					subagentId: "wc-sub-1",
					workflowRunId: "run-1",
					role: "scanner",
					objective: "Scan files",
				}),
			),
			TURN,
		);
		expect(onlyItem(flowChild)).toMatchObject({
			parentItemId: "flow-item",
		});

		const flowDone = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "flow-item",
					kind: "workflow",
					status: "completed",
					revision: 2,
					workflowRunId: "run-1",
					entryId: "audit-flow",
					finalSummary: "All checks passed",
					durationMs: 9000,
					children: [
						{
							childId: "wc-1",
							attempt: 1,
							status: "completed",
							terminal: "completed",
							label: "Scan",
						},
					],
				}),
			),
			TURN,
		);
		expect(onlyItem(flowDone)).toMatchObject({
			status: "completed",
			subagentStatus: "idle",
			content: [
				{ type: "text", text: "All checks passed" },
				{ type: "text", text: "Scan (attempt 1) — completed" },
			],
		});
	});

	it("nests a delivered subagent input and drops the queued one", () => {
		const items = make();
		items.map(
			"item/started",
			frame(
				wire({
					itemId: "sub-item-2",
					kind: "subagent",
					subagentId: "child-2",
					role: "runner",
					objective: "Run checks",
				}),
			),
			TURN,
		);
		const queued = items.map(
			"item/started",
			frame(
				wire({
					itemId: "in-q",
					kind: "subagentInput",
					subagentId: "child-2",
					commandId: "cmd-9",
					inputPhase: "queued",
					text: "Focus on tests",
				}),
			),
			TURN,
		);
		expect(queued).toEqual([]);
		const delivered = items.map(
			"item/started",
			frame(
				wire({
					itemId: "in-d",
					kind: "subagentInput",
					subagentId: "child-2",
					commandId: "cmd-9",
					inputPhase: "delivered",
					text: "Focus on tests",
				}),
			),
			TURN,
		);
		expect(onlyItem(delivered)).toMatchObject({
			id: "subagent-input:cmd-9",
			kind: "user_message",
			parentItemId: "sub-item-2",
			clientId: "cmd-9",
			content: [{ type: "text", text: "Focus on tests" }],
		});
	});

	it("turns write_todos into one plan item for the turn", () => {
		const items = make();
		const first = items.map(
			"item/started",
			frame(
				wire({
					itemId: "todo-1",
					kind: "toolCall",
					tool: "muse.write_todos",
					args: JSON.stringify({
						todos: [
							{ text: "Step one", status: "in_progress" },
							{ text: "Step two", status: "pending" },
							{ text: "Old step", status: "cancelled" },
						],
					}),
				}),
			),
			TURN,
		);
		expect(onlyItem(first)).toMatchObject({
			id: `plan:${TURN}`,
			kind: "plan",
			entries: [
				{ text: "Step one", status: "in_progress" },
				{ text: "Step two", status: "pending" },
			],
		});
		const second = items.map(
			"item/started",
			frame(
				wire({
					itemId: "todo-2",
					kind: "toolCall",
					tool: "write_todos",
					args: JSON.stringify({
						todos: [{ text: "Step one", status: "completed" }],
					}),
				}),
			),
			TURN,
		);
		expect(onlyItem(second).id).toBe(`plan:${TURN}`);
	});

	it("maps a user shell run onto the caller's turn", () => {
		const items = make();
		const started = items.map(
			"item/started",
			frame(
				wire({
					itemId: "sh1",
					kind: "userShell",
					turnId: null,
					commandText: "echo hi",
					commandId: "cmd-sh",
				}),
			),
			TURN,
		);
		expect(started[0]).toMatchObject({ turnId: TURN });
		items.map(
			"item/delta",
			{ itemId: "sh1", delta: "h", field: "output" },
			TURN,
		);
		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "sh1",
					kind: "userShell",
					status: "completed",
					revision: 2,
					turnId: null,
					commandText: "echo hi",
					commandId: "cmd-sh",
					visibleOutput: "hi\n",
					exitCode: 0,
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			kind: "tool_call",
			toolName: "userShell",
			toolKind: "execute",
			content: [
				{ type: "terminal", command: "echo hi", output: "hi\n", exitCode: 0 },
			],
		});
	});

	it("drops user messages by default and keeps them when asked", () => {
		const plain = make();
		const userFrame = frame(
			wire({
				itemId: "u1",
				kind: "userMessage",
				status: "completed",
				text: "Hello agent",
				commandId: "cmd-1",
			}),
		);
		expect(plain.map("item/completed", userFrame, TURN)).toEqual([]);

		const eager = make({ userMessages: true });
		expect(
			onlyItem(eager.map("item/completed", userFrame, TURN)),
		).toMatchObject({
			id: "u1",
			kind: "user_message",
			clientId: "cmd-1",
			content: [{ type: "text", text: "Hello agent" }],
		});

		const hidden = frame(
			wire({
				itemId: "u2",
				kind: "userMessage",
				status: "completed",
				text: "<superset-context>secret</superset-context>",
				commandId: "cmd-2",
			}),
		);
		expect(
			make({ userMessages: true }).map("item/completed", hidden, TURN),
		).toEqual([]);
	});

	it("rebuilds earlier history as user and agent items in order", () => {
		const items = make();
		const events = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "hist-1",
					kind: "earlierHistory",
					status: "completed",
					earlierHistory: {
						messages: [
							{ role: "user", text: "First ask" },
							{ role: "assistant", text: "First reply" },
							{ role: "system", text: "skip me" },
						],
					},
				}),
			),
			TURN,
		);
		expect(events).toHaveLength(2);
		const first = itemOf(events, "hist-1:0");
		const second = itemOf(events, "hist-1:1");
		expect(first).toMatchObject({ kind: "user_message" });
		expect(second).toMatchObject({
			kind: "agent_message",
			text: "First reply",
		});
		expect(second.startedAtMs).toBeGreaterThan(first.startedAtMs);
	});

	it("closes a backgrounded tool call from its terminal completion", () => {
		const items = make();
		items.map(
			"item/started",
			frame(
				wire({
					itemId: "bg1",
					kind: "toolCall",
					tool: "muse.powershell",
					callId: "call-bg",
					args: JSON.stringify({ command: "slow-task" }),
					visibleOutput: "",
				}),
			),
			TURN,
		);
		const backgrounded = items.map(
			"item/updated",
			frame(
				wire({
					itemId: "bg1",
					kind: "toolCall",
					revision: 2,
					tool: "muse.powershell",
					callId: "call-bg",
					args: JSON.stringify({ command: "slow-task" }),
					visibleOutput: "working",
					background: true,
				}),
			),
			TURN,
		);
		expect(onlyItem(backgrounded)).toMatchObject({
			status: "running",
			rawOutput: { background: true },
		});

		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "bg1-done",
					kind: "backgroundTerminalCompletion",
					status: "completed",
					backgroundTerminalCompletion: {
						command: "slow-task",
						output: "finished output",
						terminalStatus: "completed",
						toolCallId: "call-bg",
						exitCode: 0,
					},
				}),
			),
			TURN,
		);
		expect(onlyItem(done)).toMatchObject({
			id: "bg1",
			kind: "tool_call",
			status: "completed",
			content: [
				{
					type: "terminal",
					command: "slow-task",
					output: "finished output",
					exitCode: 0,
				},
			],
		});
	});

	it("prefixes ids and nests items for a child session instance", () => {
		const child = make({
			idPrefix: "sub:child-1:",
			parentItemId: "sub-item-1",
			userMessages: true,
		});
		const started = child.map(
			"item/started",
			frame(wire({ itemId: "cm1", kind: "agentMessage", text: "" })),
			TURN,
		);
		expect(onlyItem(started)).toMatchObject({
			id: "sub:child-1:cm1",
			parentItemId: "sub-item-1",
			agentMessageId: "cm1",
		});
		const delta = child.map(
			"item/delta",
			{ itemId: "cm1", delta: "work" },
			TURN,
		);
		expect(delta).toEqual([
			{
				kind: "delta",
				delta: {
					type: "text",
					itemId: "sub:child-1:cm1",
					append: "work",
					parentItemId: "sub-item-1",
				},
			},
		]);
	});

	it("keeps the first turn stamp for an item and falls back to the wire turn", () => {
		const items = make();
		const started = items.map(
			"item/started",
			frame(
				wire({
					itemId: "k1",
					kind: "toolCall",
					tool: "noop",
					args: "{}",
					turnId: "wire-turn",
				}),
			),
			"paradev-turn-a",
		);
		expect(started[0]).toMatchObject({ turnId: "paradev-turn-a" });
		const done = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "k1",
					kind: "toolCall",
					status: "completed",
					revision: 2,
					tool: "noop",
					args: "{}",
					turnId: "wire-turn",
				}),
			),
			"paradev-turn-b",
		);
		expect(done[0]).toMatchObject({ turnId: "paradev-turn-a" });

		const fallback = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "k2",
					kind: "agentMessage",
					status: "completed",
					text: "hi",
					turnId: "wire-turn-2",
				}),
			),
			"",
		);
		expect(fallback[0]).toMatchObject({ turnId: "wire-turn-2" });
	});

	it("maps notices and drops housekeeping kinds", () => {
		const items = make();
		const compacted = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "c1",
					kind: "compaction",
					status: "completed",
					outcome: "compacted",
				}),
			),
			TURN,
		);
		expect(onlyItem(compacted)).toMatchObject({
			kind: "notice",
			noticeKind: "compaction",
			text: "Conversation history was compacted",
		});

		const systemNotice = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "n1",
					kind: "systemNotice",
					status: "completed",
					noticeSeverity: "error",
					text: "Monitor stopped",
				}),
			),
			TURN,
		);
		expect(onlyItem(systemNotice)).toMatchObject({
			kind: "notice",
			noticeKind: "error",
			text: "Monitor stopped",
		});

		expect(
			items.map(
				"item/completed",
				frame(
					wire({
						itemId: "h1",
						kind: "hookRun",
						status: "completed",
						label: "Lint hook",
					}),
				),
				TURN,
			),
		).toEqual([]);
		const blocked = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "h2",
					kind: "hookRun",
					status: "rejected",
					runStatus: "blocked",
					label: "Guard hook",
					reason: "blocked the call",
				}),
			),
			TURN,
		);
		expect(onlyItem(blocked)).toMatchObject({
			kind: "notice",
			text: "Guard hook: blocked the call",
		});

		expect(
			items.map(
				"item/started",
				frame(
					wire({
						itemId: "rem-1",
						kind: "reminderChild",
						reminderAgentId: "checks",
					}),
				),
				TURN,
			),
		).toEqual([]);
	});

	it("renders unknown kinds generically and ignores other notifications", () => {
		const items = make();
		expect(items.map("turn/started", { turnId: "x" }, TURN)).toEqual([]);
		expect(items.map("item/started", { nope: true }, TURN)).toEqual([]);
		expect(
			items.map(
				"item/delta",
				{ itemId: "m1", delta: "x", field: "mystery" },
				TURN,
			),
		).toEqual([]);

		const unknown = items.map(
			"item/completed",
			frame(
				wire({
					itemId: "u9",
					kind: "futureKind",
					status: "completed",
					fallbackText: "Did a new thing",
				}),
			),
			TURN,
		);
		expect(onlyItem(unknown)).toMatchObject({
			id: "u9",
			kind: "notice",
			noticeKind: "info",
			text: "Did a new thing",
		});
	});

	it("keeps replay order with increasing start times", () => {
		const items = make();
		const starts: number[] = [];
		for (const itemId of ["a1", "a2", "a3"]) {
			const events = items.map(
				"item/completed",
				frame(
					wire({
						itemId,
						kind: "agentMessage",
						status: "completed",
						text: itemId,
						recordedAt: "2026-01-01T00:00:00.000Z",
					}),
				),
				TURN,
			);
			starts.push(onlyItem(events).startedAtMs);
		}
		expect(starts[0]).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
		expect(starts[1]).toBeGreaterThan(starts[0] as number);
		expect(starts[2]).toBeGreaterThan(starts[1] as number);
	});

	it("emits items that pass the chat protocol schema", () => {
		const items = make({ userMessages: true });
		const frames: Array<[string, Record<string, unknown>]> = [
			[
				"item/completed",
				frame(
					wire({
						itemId: "v1",
						kind: "userMessage",
						status: "completed",
						text: "ask",
						commandId: "c-v1",
					}),
				),
			],
			[
				"item/completed",
				frame(
					wire({
						itemId: "v2",
						kind: "agentMessage",
						status: "completed",
						text: "answer",
					}),
				),
			],
			[
				"item/completed",
				frame(
					wire({
						itemId: "v3",
						kind: "reasoning",
						status: "completed",
						summary: ["why"],
					}),
				),
			],
			[
				"item/completed",
				frame(
					wire({
						itemId: "v4",
						kind: "toolCall",
						status: "completed",
						tool: "muse.powershell",
						args: JSON.stringify({ command: "echo ok" }),
						visibleOutput: "ok",
					}),
				),
			],
			[
				"item/completed",
				frame(
					wire({
						itemId: "v5",
						kind: "subagent",
						status: "completed",
						subagentId: "child-v",
						objective: "Check",
					}),
				),
			],
			[
				"item/completed",
				frame(
					wire({
						itemId: "v6",
						kind: "compaction",
						status: "completed",
					}),
				),
			],
		];
		for (const [method, params] of frames) {
			for (const event of items.map(method, params, TURN)) {
				if (event.kind !== "item") continue;
				const parsed = itemSchema.safeParse(event.item);
				expect(parsed.success).toBe(true);
			}
		}
	});
});
