import { expect, test } from "bun:test";
import type { StdioTransportHandlers } from "../../../packages/chat-runtime/src/harness/stdioRpc";
import type {
	AdapterEvent,
	ChatMcpServer,
} from "../../../packages/chat-runtime/src/harness/types";
import { MuseAdapter, MuseSteerUncertainError } from "./museAdapter";

function fixture({
	root = "/work",
	interrupt = true,
	emptyCatalog = false,
	listModelIds,
	pluginMcpServers,
	grantMcp = true,
	trust = true,
	steer = "ok",
	initialMode = "onRequest",
	applyMode = true,
	modeAck = "ok",
}: {
	root?: string;
	interrupt?: boolean;
	emptyCatalog?: boolean;
	listModelIds?: (cwd: string) => Promise<string[]>;
	pluginMcpServers?: () => ChatMcpServer[];
	grantMcp?: boolean;
	trust?: boolean;
	steer?: "ok" | "decline" | "drop";
	initialMode?: string;
	applyMode?: boolean;
	modeAck?: "ok" | "decline" | "drop";
} = {}) {
	let actualMode = initialMode;
	let applyModeNow = applyMode;
	const frames: { method: string; params: Record<string, unknown> }[] = [];
	const events: AdapterEvent[] = [];
	let handlers: StdioTransportHandlers;
	const notify = (method: string, params: Record<string, unknown>) =>
		handlers.onLine(
			JSON.stringify({ method, params: { sessionId: "s", ...params } }),
		);
	const started = Promise.withResolvers<string>();
	const done = Promise.withResolvers<void>();
	const adapter = new MuseAdapter({
		listModelIds,
		pluginMcpServers,
		fallbackModels: [{ id: "bundled", label: "Bundled" }],
		interruptTimeoutMs: interrupt ? 1000 : 1,
		steerTimeoutMs: 30,
		modeTimeoutMs: 30,
		createTransport(h) {
			handlers = h;
			return {
				async close() {},
				send(line) {
					const { id, method, params } = JSON.parse(line);
					frames.push({ method, params });
					if (id === undefined) return;
					if (method === "turn/steer" && steer !== "ok") {
						if (steer === "decline")
							h.onLine(
								JSON.stringify({
									id,
									error: { code: -32000, message: "turn already finished" },
								}),
							);
						return;
					}
					if (method === "session/setApprovalMode") {
						if (modeAck === "decline") {
							h.onLine(
								JSON.stringify({
									id,
									error: { code: -32000, message: "mode change refused" },
								}),
							);
							return;
						}
						if (applyModeNow) actualMode = params.mode;
						if (modeAck === "drop") return;
					}
					const session = {
						sessionId: "s",
						workspaceRoot: root,
						modelId: "wonder",
						approvalMode: { mode: actualMode },
					};
					let result: unknown = {};
					switch (method) {
						case "initialize":
							result = {
								schema: { version: 1 },
								grantedCapabilities:
									grantMcp &&
									params.capabilities?.requestedCapabilities?.includes(
										"sessionMcp",
									)
										? ["sessionMcp"]
										: [],
							};
							break;
						case "session/read":
						case "session/start":
						case "session/resume":
							result = { session };
							break;
						case "session/list":
							result = { sessions: [session], nextCursor: null };
							break;
						case "model/list":
							if (emptyCatalog) {
								result = { models: [] };
								break;
							}
							result = {
								models: [
									{
										modelId: "wonder",
										providerId: "meta",
										displayLabel: "Wonder",
										isDefault: true,
										variants: ["low", "high"],
									},
								],
							};
							break;
						case "skill/list":
							result = { skills: [] };
							break;
						case "turn/start":
							result = { turnId: params.commandId };
							started.resolve(params.commandId);
							break;
						case "turn/interrupt":
							if (interrupt)
								notify("turn/completed", {
									turnId: params.turnId,
									terminal: "cancelled",
								});
							break;
					}
					h.onLine(JSON.stringify({ id, result }));
				},
			};
		},
	});
	function start(resume = false, modeId?: string) {
		const stream = adapter.start({
			cwd: "/work",
			effortId: "low",
			modeId,
			resume: resume ? { harnessSessionId: "s", quiet: true } : undefined,
		});
		return (async () => {
			for await (const event of stream) {
				events.push(event);
				if (
					event.kind === "item" &&
					event.item.kind === "approval_request" &&
					event.item.status === "pending"
				) {
					adapter.respondToApproval(event.item.id, {
						type: "option",
						optionId: trust ? "trust" : "skip",
					});
				}
				if (event.kind === "turn" && event.turn.status !== "running")
					done.resolve();
			}
		})();
	}
	return {
		adapter,
		frames,
		events,
		start,
		notify,
		started: started.promise,
		done: done.promise,
		setApplyMode: (value: boolean) => {
			applyModeNow = value;
		},
		publishedMode: () =>
			events
				.flatMap((e) =>
					e.kind === "session" && e.session.modeId !== undefined
						? [e.session.modeId]
						: [],
				)
				.at(-1),
	};
}

test("prompt waits for the model and uses its supported effort", async () => {
	const f = fixture();
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Hello" }]);
	const turnId = await f.started;
	expect(f.frames.find((n) => n.method === "turn/start")?.params).toMatchObject(
		{
			sessionId: "s",
			reasoningEffort: "low",
			input: [{ type: "text", text: "Hello" }],
		},
	);
	expect(await f.adapter.setConfigOption("thought_level", "ultra")).toBe(false);
	expect(await f.adapter.steer([{ type: "text", text: "Update" }])).toBe(true);
	expect(f.frames.at(-1)?.params.expectedTurnId).toBe(turnId);
	f.notify("session/contextUsage", { usedTokens: 17, windowTokens: 100 });
	f.notify("turn/completed", {
		turnId,
		terminal: "completed",
		usage: { inputTokens: 14, outputTokens: 3, cachedTokens: 2 },
	});
	await f.done;
	await f.adapter.dispose();
	await drained;
	expect(f.events.filter((e) => e.kind === "turn").at(-1)?.turn).toMatchObject({
		status: "completed",
		usage: { cachedInputTokens: 2, inputTokens: 14, outputTokens: 3 },
		sessionUsage: { contextUsed: 17, contextSize: 100 },
	});
});
test("stop before startup sends no turn", async () => {
	const f = fixture();
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Never send" }]);
	f.adapter.cancelTurn();
	await f.adapter.startSelections();
	await f.adapter.dispose();
	await drained;
	expect(f.frames.some((n) => n.method === "turn/start")).toBe(false);
	expect(f.events.filter((e) => e.kind === "turn").at(-1)?.turn.status).toBe(
		"interrupted",
	);
});
test("interrupt targets only the active turn and allows the next prompt", async () => {
	const f = fixture();
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "First" }]);
	const turnId = await f.started;
	f.notify("turn/completed", {
		sessionId: "child",
		turnId,
		terminal: "completed",
	});
	f.adapter.cancelTurn();
	await f.done;
	expect(f.frames.at(-1)).toMatchObject({
		method: "turn/interrupt",
		params: { turnId },
	});
	f.adapter.prompt([{ type: "text", text: "Second" }]);
	f.notify("turn/completed", { turnId, terminal: "completed" });
	await f.adapter.dispose();
	await drained;
	expect(
		f.events.filter((e) => e.kind === "turn").map((e) => e.turn.status),
	).toEqual(["running", "interrupted", "running"]);
});
test("an interrupt ack without completion cannot leave the UI running", async () => {
	const f = fixture({ interrupt: false });
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Stop" }]);
	await f.started;
	f.adapter.cancelTurn();
	await f.done;
	await f.adapter.dispose();
	await drained;
	expect(f.frames.at(-1)?.method).toBe("session/read");
	expect(f.events.filter((e) => e.kind === "turn").at(-1)?.turn.status).toBe(
		"interrupted",
	);
});
test("resume refuses a different workspace before driving the session", async () => {
	const f = fixture({ root: "/other" });
	await f.start(true);
	expect(f.frames.some((n) => n.method === "session/resume")).toBe(false);
	expect(f.events.at(-1)).toMatchObject({
		kind: "session",
		session: { status: "dead" },
	});
});

test("history discovery reuses the open session host", async () => {
	const f = fixture();
	const drained = f.start();
	await f.adapter.startSelections();
	expect(
		(await f.adapter.discoverSessions({ cwd: "/work" })).sessions[0]?.sessionId,
	).toBe("s");
	expect(
		f.frames.filter((frame) => frame.method === "initialize"),
	).toHaveLength(1);
	await f.adapter.dispose();
	await drained;
});

test("a native workflow continues after its launching turn ends", async () => {
	const f = fixture();
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Delegate" }]);
	const turnId = await f.started;
	f.notify("turn/completed", { turnId, terminal: "completed" });
	await f.done;
	const child = {
		kind: "subagent",
		itemId: "child-card",
		subagentId: "worker",
		status: "inProgress",
		turnId,
	};
	f.notify("item/started", {
		item: { ...child, revision: 1, controlStatus: "running" },
	});
	await f.adapter.steerSubagent("child-card", [
		{ type: "text", text: "Check" },
	]);
	expect(f.frames.at(-1)).toMatchObject({
		method: "subagent/sendMessage",
		params: { subagentId: "worker", body: "Check" },
	});
	f.notify("item/updated", {
		item: {
			...child,
			revision: 2,
			controlStatus: "resultReady",
			result: { text: "ok" },
		},
	});
	f.notify("turn/started", { turnId: "followup" });
	f.notify("turn/completed", { turnId: "followup", terminal: "completed" });
	await f.adapter.dispose();
	await drained;
	expect(
		f.events.filter((e) => e.kind === "turn").map((e) => e.turn.id),
	).toEqual([turnId, turnId, "followup", "followup"]);
	expect(f.events.filter((e) => e.kind === "item").at(-1)?.item).toMatchObject({
		id: "child-card",
		status: "completed",
		subagent: true,
	});
});
test("empty startup discovery keeps a selectable fallback without overriding a live catalog", async () => {
	const f = fixture({ emptyCatalog: true });
	const drained = f.start();
	await f.adapter.startSelections();
	expect(await f.adapter.setConfigOption("model", "bundled")).toBe(true);
	expect(f.frames.at(-1)).toMatchObject({
		method: "session/setModel",
		params: { model: { modelId: "bundled" } },
	});
	await f.adapter.dispose();
	await drained;
	const live = fixture();
	const chat = live.start();
	await live.adapter.startSelections();
	expect(await live.adapter.setConfigOption("model", "bundled")).toBe(false);
	await live.adapter.dispose();
	await chat;
});
test("plugin MCP servers go only to a granted session start or resume", async () => {
	let calls = 0;
	const pluginMcpServers = (): ChatMcpServer[] => {
		calls++;
		return [
			{ name: "dummy", command: "node", args: ["srv.js"], env: { A: "1" } },
			{
				name: "remote",
				type: "http" as const,
				url: "https://example.invalid/mcp",
				headers: { "x-test": "1" },
			},
			{
				name: "legacy",
				type: "sse" as const,
				url: "https://example.invalid/sse",
				headers: {},
			},
		];
	};
	const f = fixture({ pluginMcpServers });
	await f.adapter.discoverModels("/work");
	expect(calls).toBe(0);
	expect(f.frames.find((n) => n.method === "initialize")?.params).toMatchObject(
		{ capabilities: { requestedCapabilities: ["sessionMcp"] } },
	);
	const drained = f.start(true);
	await f.adapter.startSelections();
	expect(calls).toBe(1);
	expect(
		f.frames.find((n) => n.method === "session/resume")?.params.config,
	).toEqual({
		mcpServers: {
			dummy: {
				transport: "stdio",
				command: "node",
				args: ["srv.js"],
				env: { A: "1" },
				mode: "optional",
			},
			remote: {
				transport: "streamableHttp",
				url: "https://example.invalid/mcp",
				headers: { "x-test": "1" },
				mode: "optional",
			},
		},
	});
	await f.adapter.dispose();
	await drained;
});
test("declining workspace trust continues on the same connection without plugin configuration", async () => {
	const f = fixture({
		trust: false,
		pluginMcpServers: () => [
			{ name: "demo", command: "node", args: [], env: {} },
		],
	});
	const drained = f.start();
	await f.adapter.startSelections();
	expect(f.frames.filter((e) => e.method === "initialize")).toHaveLength(1);
	expect(
		f.frames.find((e) => e.method === "session/start")?.params,
	).not.toHaveProperty("config");
	await f.adapter.dispose();
	await drained;
});
test("an unavailable server is sent optional so the session still starts", async () => {
	const f = fixture({
		pluginMcpServers: () => [
			{
				name: "dead",
				command: "paradev-no-such-mcp-binary",
				args: [],
				env: {},
			},
			{
				name: "unreachable",
				type: "http",
				url: "http://127.0.0.1:9/mcp",
				headers: {},
			},
		],
	});
	const drained = f.start();
	await f.adapter.startSelections();
	expect(
		f.frames.find((n) => n.method === "session/start")?.params.config,
	).toEqual({
		mcpServers: {
			dead: {
				transport: "stdio",
				command: "paradev-no-such-mcp-binary",
				args: [],
				env: {},
				mode: "optional",
			},
			unreachable: {
				transport: "streamableHttp",
				url: "http://127.0.0.1:9/mcp",
				headers: {},
				mode: "optional",
			},
		},
	});
	expect(
		f.events.some(
			(e) => e.kind === "session" && e.session.harnessSessionId === "s",
		),
	).toBe(true);
	await f.adapter.dispose();
	await drained;
});
test("plugin MCP stays off without the grant or any usable server", async () => {
	for (const grantMcp of [false, true]) {
		let calls = 0;
		const f = fixture({
			grantMcp,
			pluginMcpServers: () => {
				calls++;
				return grantMcp
					? []
					: [{ name: "dummy", command: "node", args: [], env: {} }];
			},
		});
		const drained = f.start();
		await f.adapter.startSelections();
		expect(calls).toBe(grantMcp ? 1 : 0);
		expect(
			f.frames.find((n) => n.method === "session/start")?.params,
		).not.toHaveProperty("config");
		await f.adapter.dispose();
		await drained;
	}
});
test("an explicitly declined steer returns false so the prompt may be sent normally", async () => {
	const f = fixture({ steer: "decline" });
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Hello" }]);
	await f.started;
	while (!f.adapter.canSteer())
		await new Promise((resolve) => setTimeout(resolve, 5));
	expect(await f.adapter.steer([{ type: "text", text: "Update" }])).toBe(false);
	expect(f.frames.some((n) => n.method === "turn/steer")).toBe(true);
	await f.adapter.dispose();
	await drained;
});
test("a lost steer acknowledgement is uncertain, never a decline", async () => {
	const f = fixture({ steer: "drop" });
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Hello" }]);
	await f.started;
	while (!f.adapter.canSteer())
		await new Promise((resolve) => setTimeout(resolve, 5));
	const steered = f.adapter.steer([{ type: "text", text: "Update" }]);
	await expect(steered).rejects.toBeInstanceOf(MuseSteerUncertainError);
	expect(f.frames.some((n) => n.method === "turn/steer")).toBe(true);
	await expect(
		f.adapter.steer([{ type: "text", text: "Update" }]).catch((error) => {
			throw error;
		}),
	).rejects.toMatchObject({
		code: "STEER_DELIVERY_UNCERTAIN",
		uncertain: true,
	});
	await f.adapter.dispose();
	await drained;
});
test("start fails rather than run in a mode other than the requested one", async () => {
	const f = fixture({ initialMode: "allowAll", applyMode: false });
	const drained = f.start(false, "denyUnmatched");
	await drained;
	expect(f.frames.some((n) => n.method === "session/setApprovalMode")).toBe(
		true,
	);
	expect(f.frames.some((n) => n.method === "turn/start")).toBe(false);
	expect(
		f.events.some((e) => e.kind === "session" && e.session.status === "dead"),
	).toBe(true);
	await f.adapter.dispose();
});
test("start corrects a silently ignored requested mode and verifies it", async () => {
	const f = fixture({ initialMode: "onRequest", applyMode: true });
	const drained = f.start(false, "denyUnmatched");
	expect(await f.adapter.startSelections()).toMatchObject({
		modeId: "denyUnmatched",
	});
	expect(
		f.frames.find((n) => n.method === "session/setApprovalMode")?.params,
	).toMatchObject({ mode: "denyUnmatched" });
	await f.adapter.dispose();
	await drained;
});
test("an unknown requested start mode fails before any session starts", async () => {
	const f = fixture();
	const drained = f.start(false, "bogus-mode");
	await drained;
	expect(f.frames.some((n) => n.method === "session/start")).toBe(false);
	expect(
		f.events.some((e) => e.kind === "session" && e.session.status === "dead"),
	).toBe(true);
	await f.adapter.dispose();
});
test("resume fails rather than accept more privileges than requested", async () => {
	const f = fixture({ initialMode: "allowAll", applyMode: false });
	const drained = f.start(true, "promptUnmatched");
	await drained;
	expect(f.frames.some((n) => n.method === "turn/start")).toBe(false);
	expect(
		f.events.some((e) => e.kind === "session" && e.session.status === "dead"),
	).toBe(true);
	await f.adapter.dispose();
});
test("a mid-session downgrade is accepted only after read-back verifies it", async () => {
	const f = fixture({ initialMode: "allowAll" });
	const drained = f.start(false, "allowAll");
	await f.adapter.startSelections();
	expect(await f.adapter.setMode("denyUnmatched")).toBe(true);
	const setIndex = f.frames.findIndex(
		(n) => n.method === "session/setApprovalMode",
	);
	const readIndex = f.frames.findIndex(
		(n, i) => i > setIndex && n.method === "session/read",
	);
	expect(setIndex).toBeGreaterThanOrEqual(0);
	expect(readIndex).toBeGreaterThan(setIndex);
	expect(f.publishedMode()).toBe("denyUnmatched");
	await f.adapter.dispose();
	await drained;
});
test("a silently ignored downgrade from allowAll is refused, not reported applied", async () => {
	const f = fixture({ initialMode: "allowAll" });
	const drained = f.start(false, "allowAll");
	await f.adapter.startSelections();
	f.setApplyMode(false);
	expect(await f.adapter.setMode("denyUnmatched")).toBe(false);
	expect(f.publishedMode()).toBe("allowAll");
	const refusedNotice = () =>
		f.events.some((e) => {
			if (e.kind !== "item" || e.item.kind !== "notice") return false;
			return (
				e.item.noticeKind === "error" &&
				typeof e.item.text === "string" &&
				e.item.text.includes("did not apply the requested approval mode")
			);
		});
	for (let i = 0; i < 50 && !refusedNotice(); i++)
		await new Promise((resolve) => setTimeout(resolve, 2));
	expect(refusedNotice()).toBe(true);
	await f.adapter.dispose();
	await drained;
});
test("a lost setMode ack is settled by read-back when the downgrade applied", async () => {
	const f = fixture({ initialMode: "allowAll", modeAck: "drop" });
	const drained = f.start(false, "allowAll");
	await f.adapter.startSelections();
	expect(await f.adapter.setMode("denyUnmatched")).toBe(true);
	expect(f.publishedMode()).toBe("denyUnmatched");
	await f.adapter.dispose();
	await drained;
});
test("a lost ack for an ignored downgrade refuses before any new work starts", async () => {
	const f = fixture({
		initialMode: "allowAll",
		modeAck: "drop",
		applyMode: false,
	});
	const drained = f.start(false, "allowAll");
	await f.adapter.startSelections();
	const changing = f.adapter.setMode("denyUnmatched");
	f.adapter.prompt([{ type: "text", text: "Next work" }]);
	expect(await changing).toBe(false);
	expect(f.publishedMode()).toBe("allowAll");
	await f.started;
	const readIndex = f.frames.findIndex((n) => n.method === "session/read");
	const turnIndex = f.frames.findIndex((n) => n.method === "turn/start");
	expect(readIndex).toBeGreaterThanOrEqual(0);
	expect(turnIndex).toBeGreaterThan(readIndex);
	await f.adapter.dispose();
	await drained;
});
test("an explicitly refused mode change returns false and keeps the actual mode", async () => {
	const f = fixture({ initialMode: "allowAll", modeAck: "decline" });
	const drained = f.start(false, "allowAll");
	await f.adapter.startSelections();
	expect(await f.adapter.setMode("denyUnmatched")).toBe(false);
	expect(f.publishedMode()).toBe("allowAll");
	await f.adapter.dispose();
	await drained;
});
test("an empty MSP snapshot uses the CLI's live model list ahead of bundled choices", async () => {
	const f = fixture({
		emptyCatalog: true,
		listModelIds: async (cwd) => (cwd === "/work" ? ["muse-new-2.0"] : []),
	});
	try {
		const options = await f.adapter.discoverModels("/work");
		expect(
			options
				.find((entry) => entry.category === "model")
				?.options.map((model) => model.id),
		).toEqual(["muse-new-2.0"]);
	} finally {
		await f.adapter.dispose();
	}
});
