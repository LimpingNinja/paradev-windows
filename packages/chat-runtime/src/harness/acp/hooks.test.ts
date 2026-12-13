import { describe, expect, it } from "bun:test";
import type { Item } from "@superset/chat/protocol";
import type { AdapterEvent, ResolveAttachment } from "../types";
import { AcpAdapter } from "./acpAdapter";
import type { AcpHooks } from "./hooks";
import type { AcpTransport, AcpTransportHandlers } from "./rpcClient";
import { startOptionId } from "./startOption";

/** Generic vendor hooks over invented `x.test/*` keys: no vendor is named. */
const hooks: AcpHooks = {
	midTurnPrompts: (caps) =>
		(caps._meta as Record<string, unknown> | undefined)?.["x.test/midTurn"] ===
		true,
	modelSupportsImages: (option) => {
		const value = (option._meta as Record<string, unknown> | undefined)?.[
			"x.test/images"
		];
		return typeof value === "boolean" ? value : undefined;
	},
	approvalTitle: (toolCall) => {
		const value = (toolCall as { _meta?: Record<string, unknown> } | null)
			?._meta?.["x.test/command"];
		return typeof value === "string" ? value : undefined;
	},
	toolName: (update) => {
		const value = (update as { _meta?: Record<string, unknown> } | null)
			?._meta?.["x.test/tool"];
		return typeof value === "string" ? value : undefined;
	},
	exactStartOption: (id) => id.includes("-pair-"),
	childEvent: (update) => {
		const meta = update._meta as Record<string, unknown> | undefined;
		if (!meta) return undefined;
		const started = meta["x.test/child_started"] as
			| { id: string; title?: string; task?: string }
			| undefined;
		if (started)
			return {
				kind: "started",
				childId: `test:${started.id}`,
				title: started.title,
				task: started.task,
			};
		const completed = meta["x.test/child_completed"] as
			| { id: string; success: boolean; summary?: string }
			| undefined;
		if (completed)
			return {
				kind: "completed",
				childId: `test:${completed.id}`,
				success: completed.success,
				summary: completed.summary,
			};
		const owner = meta["x.test/owner"];
		if (typeof owner === "string" && owner && owner !== "root")
			return { kind: "activity", childId: `test:${owner}` };
		return undefined;
	},
};

class FakeAgent {
	readonly sent: Array<Record<string, unknown>> = [];
	configOptions: Array<Record<string, unknown>> | null = null;
	failLaterPrompts = false;
	private handlers!: AcpTransportHandlers;
	private prompts = 0;

	transport(handlers: AcpTransportHandlers): AcpTransport {
		this.handlers = handlers;
		return {
			send: (line) => this.onSend(line),
			close: async () => undefined,
		};
	}

	notify(sessionId: string, update: Record<string, unknown>): void {
		this.handlers.onLine(
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: { sessionId, update },
			}),
		);
	}

	requestPermission(params: Record<string, unknown>): void {
		this.handlers.onLine(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 9100,
				method: "session/request_permission",
				params: { sessionId: "sess-1", ...params },
			}),
		);
	}

	promptBlocks(index: number): unknown[] {
		const frames = this.sent.filter((f) => f.method === "session/prompt");
		return (
			(frames[index]?.params as { prompt?: unknown[] } | undefined)?.prompt ??
			[]
		);
	}

	private respond(id: number, result: unknown): void {
		this.handlers.onLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
	}

	private onSend(line: string): void {
		const frame = JSON.parse(line) as {
			id?: number;
			method?: string;
			params?: Record<string, unknown>;
		};
		this.sent.push(frame as Record<string, unknown>);
		if (frame.id === undefined || frame.method === undefined) return;
		const id = frame.id;
		queueMicrotask(() => {
			if (frame.method === "initialize") {
				this.respond(id, {
					protocolVersion: 1,
					capabilities: {
						promptCapabilities: { image: true },
						_meta: { "x.test/midTurn": true },
					},
				});
			} else if (frame.method === "session/new") {
				this.respond(id, {
					sessionId: "sess-1",
					...(this.configOptions ? { configOptions: this.configOptions } : {}),
				});
			} else if (frame.method === "session/prompt") {
				this.prompts += 1;
				if (this.failLaterPrompts && this.prompts > 1) {
					this.handlers.onLine(
						JSON.stringify({
							jsonrpc: "2.0",
							id,
							error: { code: -32000, message: "steer refused" },
						}),
					);
				}
			} else {
				this.respond(id, null);
			}
		});
	}
}

async function flush(times = 12): Promise<void> {
	for (let i = 0; i < times; i++) await Promise.resolve();
}

function start(agent: FakeAgent, resolveAttachment?: ResolveAttachment) {
	let counter = 0;
	const adapter = new AcpAdapter({
		command: "fake",
		createTransport: (_opts, handlers) => agent.transport(handlers),
		hooks,
		...(resolveAttachment ? { resolveAttachment } : {}),
		now: () => 1,
		mintId: () => `id-${++counter}`,
	});
	const events: AdapterEvent[] = [];
	void (async () => {
		for await (const event of adapter.start({ cwd: "/work" }))
			events.push(event);
	})();
	return { adapter, events };
}

function items(events: AdapterEvent[]): Item[] {
	return events.flatMap((event) => (event.kind === "item" ? [event.item] : []));
}

describe("AcpHooks exact start options", () => {
	it("an exact-only id matches only itself", () => {
		const choices = [
			{ id: "a-medium-pair-b-medium", label: "A Medium + B Medium" },
			{ id: "a-medium-pair-b-2-medium", label: "A Medium + B2 Medium" },
		];
		const exact = (id: string) => id.includes("-pair-");
		expect(startOptionId(choices, "a-medium-pair-b-medium", exact)).toBe(
			"a-medium-pair-b-medium",
		);
		expect(
			startOptionId(choices, "a-high-pair-b-medium", exact),
		).toBeUndefined();
	});
});

describe("AcpHooks images", () => {
	it("links an image the current model cannot take as a block", async () => {
		const agent = new FakeAgent();
		agent.configOptions = [
			{
				id: "model",
				name: "Model",
				category: "model",
				currentValue: "text-only",
				options: [
					{
						value: "text-only",
						name: "Text only",
						_meta: { "x.test/images": false },
					},
				],
			},
		];
		const { adapter } = start(agent, async () => ({
			path: "/tmp/shot.png",
			mimeType: "image/png",
			data: "YmFzZTY0",
		}));
		await flush();
		adapter.prompt([
			{
				type: "attachment",
				attachmentId: "a3",
				name: "shot.png",
				mimeType: "image/png",
			},
		]);
		await flush();
		expect(agent.promptBlocks(0)).toEqual([
			{
				type: "resource_link",
				uri: "file:///tmp/shot.png",
				name: "shot.png",
				mimeType: "image/png",
			},
		]);
		await adapter.dispose();
	});
});

describe("AcpHooks mid-turn prompts", () => {
	it("steers with session/prompt without waiting for its answer", async () => {
		const agent = new FakeAgent();
		const { adapter } = start(agent);
		await flush();
		adapter.prompt([{ type: "text", text: "start" }]);
		await flush();
		expect(adapter.canSteer?.()).toBe(true);
		await expect(
			adapter.steer?.([{ type: "text", text: "also this" }]),
		).resolves.toBe(true);
		await flush();
		expect(agent.promptBlocks(1)).toEqual([
			{ type: "text", text: "also this" },
		]);
		await adapter.dispose();
	});

	it("surfaces an asynchronous steer failure as a notice", async () => {
		const agent = new FakeAgent();
		agent.failLaterPrompts = true;
		const { adapter, events } = start(agent);
		await flush();
		adapter.prompt([{ type: "text", text: "start" }]);
		await flush();
		await expect(
			adapter.steer?.([{ type: "text", text: "also this" }]),
		).resolves.toBe(true);
		await flush();
		expect(
			items(events).some(
				(item) => "text" in item && String(item.text).includes("steer refused"),
			),
		).toBe(true);
		await adapter.dispose();
	});
});

describe("AcpHooks children and approvals", () => {
	it("runs a child from hook events and places its approval under it", async () => {
		const agent = new FakeAgent();
		const { adapter, events } = start(agent);
		await flush();
		adapter.prompt([{ type: "text", text: "start" }]);
		await flush();

		agent.notify("sess-1", {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "" },
			_meta: {
				"x.test/child_started": {
					id: "c1",
					title: "Explore",
					task: "read files",
				},
			},
		});
		await flush();
		const child = items(events).find((item) => item.id === "subagent:test:c1");
		expect(child).toMatchObject({ title: "Explore", subagent: true });

		agent.notify("sess-1", {
			sessionUpdate: "tool_call",
			toolCallId: "tc-child",
			title: "Read",
			kind: "read",
			status: "running",
			_meta: { "x.test/owner": "c1", "x.test/tool": "read_file" },
		});
		await flush();
		const tool = items(events).find(
			(item) => item.id === "sub:test:c1:tc-child",
		);
		expect(tool).toMatchObject({
			parentItemId: "subagent:test:c1",
			toolName: "read_file",
		});

		agent.requestPermission({
			toolCall: {
				toolCallId: "tc-child",
				_meta: { "x.test/command": "cat secret.txt" },
			},
			options: [
				{ optionId: "allow", name: "Allow", kind: "allow_once" },
				{ optionId: "reject", name: "Reject", kind: "reject_once" },
			],
		});
		await flush();
		const approval = items(events).find(
			(item) => item.kind === "approval_request",
		);
		expect(approval).toMatchObject({
			title: "cat secret.txt",
			parentItemId: "subagent:test:c1",
			targetItemId: "sub:test:c1:tc-child",
		});

		agent.notify("sess-1", {
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "" },
			_meta: {
				"x.test/child_completed": {
					id: "c1",
					success: true,
					summary: "found it",
				},
			},
		});
		await flush();
		const finished = items(events)
			.filter((item) => item.id === "subagent:test:c1")
			.at(-1);
		expect(finished).toMatchObject({ status: "completed" });
		expect(finished && "content" in finished ? finished.content : []).toEqual([
			{ type: "text", text: "found it" },
		]);
		await adapter.dispose();
	});

	it("does not swallow activity for a child it never saw start", async () => {
		const agent = new FakeAgent();
		const { adapter, events } = start(agent);
		await flush();
		adapter.prompt([{ type: "text", text: "start" }]);
		await flush();
		agent.notify("sess-1", {
			sessionUpdate: "tool_call",
			toolCallId: "tc-unknown",
			title: "Read",
			kind: "read",
			status: "completed",
			content: [],
			_meta: { "x.test/owner": "ghost" },
		});
		await flush();
		const tool = items(events).find((item) => item.id.endsWith("tc-unknown"));
		expect(tool).toBeDefined();
		expect(
			tool && "parentItemId" in tool ? tool.parentItemId : undefined,
		).toBeUndefined();
		await adapter.dispose();
	});
});
