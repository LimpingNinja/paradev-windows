import { expect, test } from "bun:test";
import type { StdioTransportHandlers } from "../stdioRpc";
import type { AdapterEvent } from "../types";
import { MuseAdapter } from "./museAdapter";

function fixture({
	root = "/work",
	interrupt = true,
	emptyCatalog = false,
	listModelIds,
}: {
	root?: string;
	interrupt?: boolean;
	emptyCatalog?: boolean;
	listModelIds?: (cwd: string) => Promise<string[]>;
} = {}) {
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
		fallbackModels: [{ id: "bundled", label: "Bundled" }],
		interruptTimeoutMs: interrupt ? 1000 : 1,
		createTransport(h) {
			handlers = h;
			return {
				async close() {},
				send(line) {
					const { id, method, params } = JSON.parse(line);
					frames.push({ method, params });
					if (id === undefined) return;
					const session = {
						sessionId: "s",
						workspaceRoot: root,
						modelId: "wonder",
						approvalMode: { mode: "onRequest" },
					};
					let result: unknown = {};
					switch (method) {
						case "initialize":
							result = { schema: { version: 1 } };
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
	function start(resume = false) {
		const stream = adapter.start({
			cwd: "/work",
			effortId: "low",
			resume: resume ? { harnessSessionId: "s", quiet: true } : undefined,
		});
		return (async () => {
			for await (const event of stream) {
				events.push(event);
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
