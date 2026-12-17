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
	nativeDecision,
	steer = "ok",
	initialMode = "onRequest",
	applyMode = true,
	modeAck = "ok",
	modeResult = "empty",
	nativePending = false,
	resumePending = false,
	resolveListedPending = false,
	openedSessionId,
}: {
	root?: string;
	interrupt?: boolean;
	emptyCatalog?: boolean;
	listModelIds?: (cwd: string) => Promise<string[]>;
	pluginMcpServers?: () => ChatMcpServer[];
	grantMcp?: boolean;
	nativeDecision?: "trusted" | "denied";
	steer?: "ok" | "decline" | "drop";
	initialMode?: string;
	applyMode?: boolean;
	modeAck?: "ok" | "decline" | "drop";
	modeResult?: "empty" | "effective" | "effective-no-last" | "stale-command";
	nativePending?: boolean;
	resumePending?: boolean;
	resolveListedPending?: boolean;
	openedSessionId?: string;
} = {}) {
	let actualMode = initialMode;
	let applyModeNow = applyMode;
	let readOverride: { mode?: string; sessionId?: string } | null = null;
	const nativePendingRequest = {
		approvalId: "a1",
		sessionId: "s",
		turnId: "t-pending",
		itemId: "item-1",
		toolName: "shell",
		rawArgs: "{}",
		currentRequirementId: { approvalId: "a1", sourceIndex: 0 },
		availableChoices: [
			{
				choiceId: "allow-once",
				decision: "approved",
				label: "Allow once",
				scope: "once",
			},
		],
		subject: {
			kind: "shell",
			command: "git status",
			stages: [
				{
					position: 1,
					totalStages: 1,
					argv: ["git", "status"],
					requirementId: { approvalId: "a1", sourceIndex: 0 },
					resolution: { kind: "unresolved" },
				},
			],
		},
	};
	const frames: { method: string; params: Record<string, unknown> }[] = [];
	const launches: boolean[] = [];
	const events: AdapterEvent[] = [];
	let handlers: StdioTransportHandlers;
	const notify = (method: string, params: Record<string, unknown>) =>
		handlers.onLine(
			JSON.stringify({ method, params: { sessionId: "s", ...params } }),
		);
	const pendingApproval = Promise.withResolvers<string>();
	const started = Promise.withResolvers<string>();
	const done = Promise.withResolvers<void>();
	const adapter = new MuseAdapter({
		listModelIds,
		pluginMcpServers,
		nativeTrustDecision: () => nativeDecision,
		launch: async (trusted) => {
			launches.push(trusted);
			return { command: "muse" };
		},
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
						if (modeResult !== "empty") {
							const commandId =
								modeResult === "stale-command" ? "stale" : params.commandId;
							h.onLine(
								JSON.stringify({
									id,
									result: {
										commandId,
										status: "accepted",
										applyOutcome: "completed",
										effectiveMode: {
											mode: actualMode,
											lastCommandId:
												modeResult === "effective-no-last" ? null : commandId,
											source: "approvalReconfigure",
										},
									},
								}),
							);
							return;
						}
					}
					const session = {
						sessionId:
							method === "session/resume"
								? (openedSessionId ?? "s")
								: method === "session/read"
									? (readOverride?.sessionId ?? "s")
									: "s",
						workspaceRoot: root,
						modelId: "wonder",
						approvalMode: {
							mode:
								method === "session/read"
									? (readOverride?.mode ?? actualMode)
									: actualMode,
						},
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
							result =
								(method !== "session/start" && nativePending) || resumePending
									? { session, pendingRequests: [nativePendingRequest] }
									: { session };
							break;
						case "approval/listPending":
							result = {
								approvals: resumePending ? [nativePendingRequest] : [],
								userInputs: [],
							};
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
					if (method === "session/resume" && resumePending)
						h.onLine(
							JSON.stringify({
								method: "approval/request",
								id: 99,
								params: nativePendingRequest,
							}),
						);
					if (method === "approval/listPending" && resolveListedPending)
						h.onLine(
							JSON.stringify({
								method: "approval/resolved",
								params: {
									sessionId: "s",
									turnId: "t-pending",
									approvalId: "a1",
									decision: "abort",
								},
							}),
						);
				},
			};
		},
	});
	function start(resume = false, modeId?: string, workspaceTrusted?: boolean) {
		const stream = adapter.start({
			cwd: "/work",
			effortId: "low",
			modeId,
			workspaceTrusted,
			resume: resume ? { harnessSessionId: "s", quiet: true } : undefined,
		});
		return (async () => {
			for await (const event of stream) {
				events.push(event);
				if (
					event.kind === "item" &&
					event.item.kind === "approval_request" &&
					event.item.status === "pending"
				)
					pendingApproval.resolve(event.item.id);
				if (event.kind === "turn" && event.turn.status !== "running")
					done.resolve();
			}
		})();
	}
	return {
		adapter,
		frames,
		launches,
		events,
		start,
		notify,
		started: started.promise,
		pendingApproval: pendingApproval.promise,
		done: done.promise,
		setApplyMode: (value: boolean) => {
			applyModeNow = value;
		},
		setReadOverride: (value: { mode?: string; sessionId?: string } | null) => {
			readOverride = value;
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
	expect(f.launches).toEqual([false]);
	expect(f.frames.find((n) => n.method === "initialize")?.params).toMatchObject(
		{
			capabilities: {
				requestedCapabilities: ["sessionMcp"],
				experimentalApi: true,
			},
		},
	);
	const drained = f.start(true);
	await f.adapter.startSelections();
	expect(calls).toBe(1);
	expect(
		f.frames.find((n) => n.method === "session/resume")?.params.config,
	).toEqual({
		admitSessionMcpServers: true,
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
test("plugin servers are sent on start without a trust prompt or relaunch", async () => {
	const f = fixture({
		pluginMcpServers: () => [
			{ name: "demo", command: "node", args: [], env: {} },
		],
	});
	const drained = f.start();
	await f.adapter.startSelections();
	expect(f.launches).toEqual([false]);
	expect(f.frames.filter((e) => e.method === "initialize")).toHaveLength(1);
	expect(
		f.frames.find((e) => e.method === "session/start")?.params.config,
	).toEqual({
		admitSessionMcpServers: true,
		mcpServers: {
			demo: {
				transport: "stdio",
				command: "node",
				args: [],
				env: {},
				mode: "optional",
			},
		},
	});
	expect(
		f.events.some(
			(e) => e.kind === "item" && e.item.kind === "approval_request",
		),
	).toBe(false);
	await f.adapter.dispose();
	await drained;
});
test("the serve launch is trusted only for host-trusted or natively trusted workspaces", async () => {
	const cases: {
		nativeDecision?: "trusted" | "denied";
		workspaceTrusted?: boolean;
		expected: boolean;
	}[] = [
		{ expected: false },
		{ workspaceTrusted: true, expected: true },
		{ nativeDecision: "trusted", expected: true },
		{ nativeDecision: "denied", workspaceTrusted: true, expected: false },
		{ nativeDecision: "denied", expected: false },
	];
	for (const { nativeDecision, workspaceTrusted, expected } of cases) {
		const f = fixture({ nativeDecision });
		const drained = f.start(false, undefined, workspaceTrusted);
		await f.adapter.startSelections();
		expect(f.launches).toEqual([expected]);
		await f.adapter.dispose();
		await drained;
	}
});
test("ordinary native approvals still reach the host and are answered", async () => {
	const f = fixture();
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Run it" }]);
	const turnId = await f.started;
	f.notify("approval/requested", {
		turnId,
		approvalId: "a1",
		itemId: "item-1",
		toolName: "shell",
		rawArgs: "{}",
		currentRequirementId: { approvalId: "a1", sourceIndex: 0 },
		availableChoices: [
			{
				choiceId: "allow-once",
				decision: "approved",
				label: "Allow once",
				scope: "once",
			},
			{
				choiceId: "deny-once",
				decision: "denied",
				label: "Deny",
				scope: "once",
			},
		],
		subject: {
			kind: "shell",
			command: "git status",
			stages: [
				{
					position: 1,
					totalStages: 1,
					argv: ["git", "status"],
					requirementId: { approvalId: "a1", sourceIndex: 0 },
					resolution: { kind: "unresolved" },
				},
			],
		},
	});
	expect(await f.pendingApproval).toBe("a1");
	f.adapter.respondToApproval("a1", {
		type: "option",
		optionId: "allow-once",
	});
	expect(f.frames.some((n) => n.params.approvalId === "a1")).toBe(true);
	f.notify("turn/completed", { turnId, terminal: "completed" });
	await f.done;
	await f.adapter.dispose();
	await drained;
});
test("an unavailable server is sent optional so the session still starts", async () => {
	const f = fixture({
		nativeDecision: "trusted",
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
async function pendingFixture(options: Parameters<typeof fixture>[0]) {
	const f = fixture(options);
	const drained = f.start();
	f.adapter.prompt([{ type: "text", text: "Run it" }]);
	const turnId = await f.started;
	f.notify("approval/requested", {
		turnId,
		approvalId: "a1",
		itemId: "item-1",
		toolName: "shell",
		rawArgs: "{}",
		currentRequirementId: { approvalId: "a1", sourceIndex: 0 },
		availableChoices: [
			{
				choiceId: "allow-once",
				decision: "approved",
				label: "Allow once",
				scope: "once",
			},
		],
		subject: {
			kind: "shell",
			command: "git status",
			stages: [
				{
					position: 1,
					totalStages: 1,
					argv: ["git", "status"],
					requirementId: { approvalId: "a1", sourceIndex: 0 },
					resolution: { kind: "unresolved" },
				},
			],
		},
	});
	expect(await f.pendingApproval).toBe("a1");
	return { f, drained, turnId };
}
test("a correlated effectiveMode confirms a switch at a pending approval without answering it", async () => {
	const { f, drained, turnId } = await pendingFixture({
		modeResult: "effective",
		nativePending: true,
	});
	expect(await f.adapter.setMode("allowAll")).toBe(true);
	expect(f.publishedMode()).toBe("allowAll");
	const setIndex = f.frames.findIndex(
		(n) => n.method === "session/setApprovalMode",
	);
	expect(
		f.frames.some((n, i) => i > setIndex && n.method === "session/read"),
	).toBe(false);
	expect(f.frames.some((n) => n.method === "approval/decide")).toBe(false);
	expect(
		f.events.some((e) => e.kind === "session" && e.session.status === "dead"),
	).toBe(false);
	f.adapter.respondToApproval("a1", {
		type: "option",
		optionId: "allow-once",
	});
	expect(f.frames.some((n) => n.method === "approval/decide")).toBe(true);
	f.notify("turn/completed", { turnId, terminal: "completed" });
	await f.done;
	await f.adapter.dispose();
	await drained;
});
test("a scoped read confirms the mode when the read carries a native pending request", async () => {
	const { f, drained, turnId } = await pendingFixture({
		nativePending: true,
	});
	expect(await f.adapter.setMode("allowAll")).toBe(true);
	expect(f.publishedMode()).toBe("allowAll");
	expect(f.frames.some((n) => n.method === "approval/decide")).toBe(false);
	expect(
		f.events.some((e) => e.kind === "session" && e.session.status === "dead"),
	).toBe(false);
	f.notify("turn/completed", { turnId, terminal: "completed" });
	await f.done;
	await f.adapter.dispose();
	await drained;
});
test("a stale effectiveMode command falls back to the scoped read", async () => {
	const f = fixture({ modeResult: "stale-command" });
	const drained = f.start();
	await f.adapter.startSelections();
	expect(await f.adapter.setMode("allowAll")).toBe(true);
	const setIndex = f.frames.findIndex(
		(n) => n.method === "session/setApprovalMode",
	);
	expect(
		f.frames.some((n, i) => i > setIndex && n.method === "session/read"),
	).toBe(true);
	await f.adapter.dispose();
	await drained;
});
test("an unverifiable mode result keeps the session and last mode and can be retried", async () => {
	const f = fixture({ initialMode: "allowAll" });
	const drained = f.start(false, "allowAll");
	await f.adapter.startSelections();
	f.setReadOverride({ sessionId: "other" });
	expect(await f.adapter.setMode("denyUnmatched")).toBe(false);
	expect(f.publishedMode()).toBe("allowAll");
	expect(
		f.events.some((e) => e.kind === "session" && e.session.status === "dead"),
	).toBe(false);
	f.setReadOverride(null);
	expect(await f.adapter.setMode("denyUnmatched")).toBe(true);
	expect(f.publishedMode()).toBe("denyUnmatched");
	await f.adapter.dispose();
	await drained;
});
test("resume re-lists a native pending approval pointer without a kind", async () => {
	const f = fixture({ resumePending: true });
	const drained = f.start(true);
	expect(await f.pendingApproval).toBe("a1");
	expect(f.frames.some((n) => n.method === "approval/listPending")).toBe(true);
	expect(
		f.events.some((e) => e.kind === "session" && e.session.status === "dead"),
	).toBe(false);
	await f.adapter.dispose();
	await drained;
});
test("resume rejects a different session id before any mode correction", async () => {
	const wrongRead = fixture();
	wrongRead.setReadOverride({ sessionId: "other" });
	await wrongRead.start(true, "denyUnmatched");
	expect(wrongRead.frames.some((n) => n.method === "session/resume")).toBe(
		false,
	);
	expect(
		wrongRead.frames.some((n) => n.method === "session/setApprovalMode"),
	).toBe(false);
	const wrongResume = fixture({
		openedSessionId: "other",
		initialMode: "allowAll",
	});
	await wrongResume.start(true, "denyUnmatched");
	expect(wrongResume.frames.some((n) => n.method === "session/resume")).toBe(
		true,
	);
	expect(
		wrongResume.frames.some((n) => n.method === "session/setApprovalMode"),
	).toBe(false);
	expect(
		wrongResume.events.some(
			(e) => e.kind === "session" && e.session.harnessSessionId !== undefined,
		),
	).toBe(false);
	expect(
		wrongResume.events.some(
			(e) => e.kind === "session" && e.session.status === "dead",
		),
	).toBe(true);
});
test("an effectiveMode without its last command id falls back to the scoped read", async () => {
	const f = fixture({ modeResult: "effective-no-last" });
	const drained = f.start();
	await f.adapter.startSelections();
	expect(await f.adapter.setMode("allowAll")).toBe(true);
	const setIndex = f.frames.findIndex(
		(n) => n.method === "session/setApprovalMode",
	);
	expect(
		f.frames.some((n, i) => i > setIndex && n.method === "session/read"),
	).toBe(true);
	await f.adapter.dispose();
	await drained;
});
test("a replayed first mode notification cannot override later verified modes, a later one can", async () => {
	const f = fixture({ modeResult: "effective" });
	const drained = f.start();
	await f.adapter.startSelections();
	expect(await f.adapter.setMode("allowAll")).toBe(true);
	const firstId = f.frames.find((n) => n.method === "session/setApprovalMode")
		?.params.commandId;
	expect(await f.adapter.setMode("onRequest")).toBe(true);
	expect(await f.adapter.setMode("denyUnmatched")).toBe(true);
	expect(f.publishedMode()).toBe("denyUnmatched");
	f.notify("session/approvalModeChanged", {
		commandId: firstId,
		mode: "allowAll",
	});
	await new Promise((resolve) => setTimeout(resolve, 5));
	expect(f.publishedMode()).toBe("denyUnmatched");
	f.notify("session/approvalModeChanged", {
		commandId: "external-later",
		mode: "promptUnmatched",
	});
	for (let i = 0; i < 50 && f.publishedMode() !== "promptUnmatched"; i++)
		await new Promise((resolve) => setTimeout(resolve, 2));
	expect(f.publishedMode()).toBe("promptUnmatched");
	await f.adapter.dispose();
	await drained;
});
test("resume does not re-open an approval resolved alongside the pending list", async () => {
	const f = fixture({ resumePending: true, resolveListedPending: true });
	const drained = f.start(true);
	expect(await f.pendingApproval).toBe("a1");
	await f.adapter.startSelections();
	await f.adapter.dispose();
	await drained;
	expect(
		f.events.flatMap((e) =>
			e.kind === "item" && e.item.kind === "approval_request"
				? [e.item.status]
				: [],
		),
	).toEqual(["pending", "answered"]);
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
