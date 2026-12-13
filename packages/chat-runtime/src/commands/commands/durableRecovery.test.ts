import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTINUE_PROMPT } from "@superset/chat/core";
import type { UserContent } from "@superset/chat/protocol";
import { eq } from "drizzle-orm";
import { FakeHarness, type ScriptedEvent } from "../../harness/fake";
import type { ChatRuntime } from "../../index";
import {
	chatOperations,
	createChatRuntime,
	takeoverLeaseKey,
} from "../../index";
import { createChatCallerFactory, createChatRouter } from "../../router";
import type { HarnessFactoryOptions, HarnessRegistry } from "../../sessions";
import { turn } from "../../testing/fixtures";
import { createBunChatDb, createTestRuntime } from "../../testing/testRuntime";
import {
	FAKE_HARNESS,
	journalEnvelopes,
	waitFor,
} from "../../testing/testUtils";

const text = (value: string): UserContent[] => [{ type: "text", text: value }];

class ThrowingSteerHarness extends FakeHarness {
	finishTurn(): void {
		this.emit({ kind: "turn", turn: turn("t1", { status: "completed" }) });
	}

	override async steer(): Promise<boolean> {
		throw new Error("steer ack lost");
	}
}

class ForkingHarness extends FakeHarness {
	forks = 0;
	async fork(): Promise<string | null> {
		this.forks++;
		await Bun.sleep(5);
		return "agent-forked";
	}
}

class KillableHarness extends FakeHarness {
	kill(): void {
		this.emit({ kind: "session", session: { status: "dead" } });
	}
}

type Captured = {
	factory: HarnessFactoryOptions[];
	startResumes: unknown[];
	adapters: FakeHarness[];
};

function registryFrom(
	scripts: (
		| ConstructorParameters<typeof FakeHarness>[0]
		| ((options: HarnessFactoryOptions) => FakeHarness)
	)[],
): { harnesses: HarnessRegistry; captured: Captured } {
	const captured: Captured = { factory: [], startResumes: [], adapters: [] };
	let calls = 0;
	const harnesses: HarnessRegistry = new Map([
		[
			FAKE_HARNESS,
			(options) => {
				captured.factory.push(options);
				const script = scripts[Math.min(calls++, scripts.length - 1)];
				const adapter =
					typeof script === "function"
						? script(options)
						: new FakeHarness(script ?? { turns: [] });
				const start = adapter.start.bind(adapter);
				adapter.start = (startOptions) => {
					captured.startResumes.push(startOptions.resume);
					return start(startOptions);
				};
				captured.adapters.push(adapter);
				return adapter;
			},
		],
	]);
	return { harnesses, captured };
}

const idleStart: ScriptedEvent[] = [
	{
		kind: "session",
		session: { status: "idle", harnessSessionId: "agent-1" },
	},
];

const completedTurn = (id: string): ScriptedEvent[] => [
	{ kind: "turn", turn: turn(id) },
	{ kind: "turn", turn: turn(id, { status: "completed" }) },
];

function create(
	runtime: ChatRuntime,
	extra: Partial<Parameters<typeof runtime.commands.createSession>[0]> = {},
) {
	return runtime.commands.createSession({
		commandId: randomUUID(),
		scopeId: "workspace-1",
		harness: FAKE_HARNESS,
		cwd: "/tmp/workspace",
		...extra,
	});
}

describe("durable prompt intake", () => {
	test("a prompt commandId replays its result after a restart instead of sending twice", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [completedTurn("t1")] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		const commandId = randomUUID();
		const sent = before.commands.prompt({
			commandId,
			sessionId,
			clientId: "client-1",
			content: text("hello"),
		});
		await waitFor(
			() => before.live.get(sessionId)?.turn?.status === "completed",
		);

		const after = open();
		const replayed = after.commands.prompt({
			commandId,
			sessionId,
			clientId: "client-1",
			content: text("hello"),
		});
		expect(replayed).toEqual(sent);
		expect(after.live.get(sessionId)).toBeNull();
		expect(captured.adapters).toHaveLength(1);
		expect(captured.adapters[0]?.prompted).toEqual([text("hello")]);

		expect(() =>
			after.commands.prompt({
				commandId,
				sessionId,
				clientId: "client-1",
				content: text("different work"),
			}),
		).toThrow(/already used with a different payload/);

		await after.dispose();
		await before.dispose();
	});

	test("a delivered prompt with no turn outcome is uncertain and never resent", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [[]] },
			{ start: idleStart, turns: [] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		const commandId = randomUUID();
		const sent = before.commands.prompt({
			commandId,
			sessionId,
			clientId: "client-1",
			content: text("maybe sent"),
		});
		expect(sent.queued).toBe(false);

		const after = open();
		const offers = after.commands.listRecoveryOffers({
			scopeId: "workspace-1",
		});
		expect(offers).toHaveLength(1);
		expect(offers[0]).toMatchObject({
			sessionId,
			supported: true,
			pending: [],
			uncertain: [{ itemId: sent.itemId, content: text("maybe sent") }],
		});
		const operationId = offers[0]?.uncertain[0]?.operationId;
		expect(operationId).toBeString();

		after.commands.resumeRecoveredSession({
			sessionId,
			cwd: "/tmp/workspace",
			sendContinue: true,
		});
		await waitFor(() => after.live.get(sessionId)?.state.status === "idle");
		expect(captured.adapters[1]?.prompted).toEqual([]);

		const retried = after.commands.prompt({
			commandId,
			sessionId,
			clientId: "client-1",
			content: text("maybe sent"),
		});
		expect(retried.itemId).toBe(sent.itemId);
		expect(captured.adapters[1]?.prompted).toEqual([]);

		const discarded = after.commands.discardRecoveryOperation({
			operationId: operationId as string,
		});
		expect(discarded?.state).toBe("discarded");

		await after.dispose();
		await before.dispose();
	});
});

describe("recovery of queued work after a crash", () => {
	test("the queued prompt runs once, in the same session, after one continue", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [[{ kind: "turn", turn: turn("t1") }]] },
			{
				start: idleStart,
				turns: [completedTurn("c1"), completedTurn("c2")],
			},
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(() => before.live.get(sessionId)?.turn?.status === "running");
		const queued = before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: text("and the docs"),
		});
		expect(queued.queued).toBe(true);

		const after = open();
		const offers = after.commands.listRecoveryOffers();
		expect(offers).toHaveLength(1);
		expect(offers[0]).toMatchObject({
			sessionId,
			interrupted: true,
			pending: [{ itemId: queued.itemId, content: text("and the docs") }],
			uncertain: [],
		});

		const resumed = after.commands.resumeRecoveredSession({
			sessionId,
			cwd: "/tmp/workspace",
			sendContinue: true,
		});
		expect(resumed.sessionId).toBe(sessionId);
		await waitFor(
			() => after.live.get(sessionId)?.turn?.status === "completed",
		);
		await waitFor(() => (captured.adapters[1]?.prompted.length ?? 0) === 2);
		await waitFor(() => after.live.get(sessionId)?.turn?.id === "c2");
		expect(captured.adapters[1]?.prompted).toEqual([
			text(CONTINUE_PROMPT),
			text("and the docs"),
		]);

		after.commands.resumeRecoveredSession({
			sessionId,
			cwd: "/tmp/workspace",
			sendContinue: true,
		});
		expect(captured.adapters[1]?.prompted).toHaveLength(2);
		const queuedItemIds = new Set(
			journalEnvelopes(after, sessionId).flatMap(({ event }) =>
				event.type === "item" && event.item.id === queued.itemId
					? [event.item.id]
					: [],
			),
		);
		expect(queuedItemIds.size).toBe(1);
		expect(after.commands.listRecoveryOffers()).toEqual([]);

		await after.dispose();
		// The crashed runtime never disposes its sessions; close its handle only.
		before.db.$client.close();
	});

	test("a missing provider keeps its offer across lists and a failed resume", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses } = registryFrom([
			{ start: idleStart, turns: [[{ kind: "turn", turn: turn("t1") }]] },
		]);
		const before = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses,
		});
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(() => before.live.get(sessionId)?.turn?.status === "running");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: text("and the docs"),
		});

		const after = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses: new Map(),
		});
		for (let list = 0; list < 2; list++) {
			const offers = after.commands.listRecoveryOffers();
			expect(offers).toHaveLength(1);
			expect(offers[0]).toMatchObject({
				sessionId,
				supported: false,
				blockedReason: "provider_unavailable",
				pending: [{ content: text("and the docs") }],
			});
		}
		expect(() =>
			after.commands.resumeRecoveredSession({
				sessionId,
				cwd: "/tmp/workspace",
			}),
		).toThrow(/unknown harness/);
		expect(after.commands.listRecoveryOffers()).toHaveLength(1);
		expect(after.sessions.get(sessionId)).not.toBeNull();

		await after.dispose();
		await before.dispose();
	});
});

describe("takeover protection", () => {
	test("a failed delayed startup keeps the source open; a later good start retires it", async () => {
		const failed = turn("t1", {
			status: "failed",
			error: { message: "agent exited", kind: "crashed" },
			completedAtMs: 2,
		});
		const { harnesses } = registryFrom([
			{
				start: idleStart,
				turns: [
					[
						{ kind: "turn", turn: turn("t1") },
						{ kind: "turn", turn: failed },
					],
				],
			},
			{
				start: [{ kind: "session", session: { status: "dead" } }],
				turns: [],
			},
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const source = create(runtime);
		await waitFor(
			() => runtime.live.get(source.sessionId)?.state.status === "idle",
		);
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId: source.sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(
			() => runtime.live.get(source.sessionId)?.turn?.status === "failed",
		);
		await runtime.live.dispose(source.sessionId);

		const leaseKey = takeoverLeaseKey({
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			agentConfigId: null,
			harnessSessionId: "agent-1",
		});
		const doomed = create(runtime, {
			resume: {
				harnessSessionId: "agent-1",
				replacesSessionId: source.sessionId,
			},
		});
		expect(doomed.sessionId).not.toBe(source.sessionId);
		await waitFor(
			() => runtime.live.get(doomed.sessionId)?.state.status === "dead",
		);
		await waitFor(() => runtime.takeovers.get(leaseKey)?.state === "blocked");
		expect(runtime.sessions.get(source.sessionId)?.closedAt).toBeNull();

		const good = create(runtime, {
			resume: {
				harnessSessionId: "agent-1",
				replacesSessionId: source.sessionId,
			},
		});
		await waitFor(
			() => runtime.live.get(good.sessionId)?.state.status === "idle",
		);
		await waitFor(
			() => runtime.sessions.get(source.sessionId)?.closedAt != null,
		);
		expect(runtime.takeovers.get(leaseKey)).toMatchObject({
			state: "confirmed",
			ownerSessionId: good.sessionId,
		});
		await runtime.dispose();
	});

	test("one live owner per native session and config; another config is its own namespace", async () => {
		const slowIdle: ScriptedEvent[] = [
			{
				kind: "session",
				delayMs: 25,
				session: { status: "idle", harnessSessionId: "agent-1" },
			},
		];
		const { harnesses, captured } = registryFrom([
			{ start: slowIdle, turns: [] },
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const first = create(runtime, {
			agentConfigId: "config-a",
			resume: { harnessSessionId: "agent-1" },
		});
		const second = create(runtime, {
			agentConfigId: "config-a",
			resume: { harnessSessionId: "agent-1" },
		});
		expect(second.sessionId).toBe(first.sessionId);
		expect(captured.adapters).toHaveLength(1);

		expect(() =>
			runtime.live.create({
				sessionId: randomUUID(),
				scopeId: "workspace-1",
				harness: FAKE_HARNESS,
				agentConfigId: "config-a",
				cwd: "/tmp/workspace",
				resume: { harnessSessionId: "agent-1" },
			}),
		).toThrow(/already running in chat session/);

		const otherConfig = create(runtime, {
			agentConfigId: "config-b",
			resume: { harnessSessionId: "agent-1" },
		});
		expect(otherConfig.sessionId).not.toBe(first.sessionId);
		expect(captured.adapters).toHaveLength(2);
		await runtime.dispose();
	});

	test("two profile UUIDs for one identity cannot take the same native lease", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({
			harnesses,
			identityRevision: (_, id) => (id === "different" ? "other" : "same"),
		});
		const resume = { harnessSessionId: "agent-1" };
		const first = create(runtime, { agentConfigId: "first", resume });
		const duplicate = () => create(runtime, { agentConfigId: "copy", resume });
		expect(duplicate).toThrow(/already running in chat session/);
		await runtime.live.require(first.sessionId).whenStarted();
		expect(duplicate).toThrow(/already running in chat session/);
		const key = takeoverLeaseKey({
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			identityRevision: "same",
			...resume,
		});
		expect(runtime.takeovers.get(key)?.ownerSessionId).toBe(first.sessionId);
		expect(captured.adapters).toHaveLength(1);
		create(runtime, { agentConfigId: "different", resume });
		expect(captured.adapters).toHaveLength(2);
		await runtime.dispose();
	});

	test("an ambiguous agent config blocks a resume that does not name its chat", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const ids: string[] = [];
		for (const agentConfigId of ["config-a", "config-b"]) {
			const { sessionId } = create(runtime, { agentConfigId });
			ids.push(sessionId);
			await waitFor(() => runtime.live.get(sessionId)?.state.status === "idle");
			await runtime.commands.closeSession({ sessionId });
		}

		expect(() =>
			create(runtime, { resume: { harnessSessionId: "agent-1" } }),
		).toThrow(/more than one agent config/);

		const resumed = create(runtime, {
			resume: {
				harnessSessionId: "agent-1",
				replacesSessionId: ids[0] as string,
			},
		});
		expect(runtime.sessions.get(resumed.sessionId)?.agentConfigId).toBe(
			"config-a",
		);
		expect(captured.factory.at(-1)?.agentConfigId).toBe("config-a");
		await runtime.dispose();
	});

	test("continueSession refuses a different native session or agent config", async () => {
		const { harnesses } = registryFrom([{ start: idleStart, turns: [] }]);
		const runtime = createTestRuntime({ harnesses });
		const { sessionId } = create(runtime, { agentConfigId: "config-a" });
		await waitFor(() => runtime.live.get(sessionId)?.state.status === "idle");
		await runtime.live.dispose(sessionId);

		expect(() =>
			runtime.commands.continueSession({
				sessionId,
				cwd: "/tmp/workspace",
				harnessSessionId: "agent-other",
			}),
		).toThrow(/bound to native session/);
		expect(() =>
			runtime.commands.continueSession({
				sessionId,
				cwd: "/tmp/workspace",
				harnessSessionId: "agent-1",
				agentConfigId: "config-b",
			}),
		).toThrow(/different agent config/);
		expect(
			runtime.commands.continueSession({
				sessionId,
				cwd: "/tmp/workspace",
				harnessSessionId: "agent-1",
			}).sessionId,
		).toBe(sessionId);
		await runtime.dispose();
	});
});

describe("strict resume forwarding", () => {
	test("a used session resumes strict through the factory and the adapter start", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [completedTurn("t1")] },
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const source = create(runtime);
		await waitFor(
			() => runtime.live.get(source.sessionId)?.state.status === "idle",
		);
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId: source.sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(
			() => runtime.live.get(source.sessionId)?.turn?.status === "completed",
		);
		await runtime.live.dispose(source.sessionId);

		create(runtime, {
			modelId: "another-model",
			resume: {
				harnessSessionId: "agent-1",
				replacesSessionId: source.sessionId,
			},
		});
		expect(captured.factory.at(-1)?.resume).toMatchObject({ strict: true });
		expect(captured.startResumes.at(-1)).toMatchObject({ strict: true });
		await runtime.dispose();
	});

	test("a session proven never used may resume without strict, under its own id", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const source = create(runtime);
		await waitFor(
			() => runtime.live.get(source.sessionId)?.state.status === "idle",
		);
		await runtime.live.dispose(source.sessionId);

		const continued = create(runtime, {
			resume: {
				harnessSessionId: "agent-1",
				replacesSessionId: source.sessionId,
			},
		});
		expect(continued.sessionId).toBe(source.sessionId);
		expect(captured.factory.at(-1)?.resume).toMatchObject({
			strict: false,
			quiet: true,
		});
		expect(captured.startResumes.at(-1)).toMatchObject({ strict: false });
		await runtime.dispose();
	});

	test("a repeated resumeSession dispatch sends its prompts once", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
			{ start: idleStart, turns: [completedTurn("t1")] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const source = create(runtime);
		await waitFor(
			() => runtime.live.get(source.sessionId)?.state.status === "idle",
		);
		await runtime.live.dispose(source.sessionId);

		const resume = () =>
			runtime.commands.resumeSession({
				scopeId: "workspace-1",
				harness: FAKE_HARNESS,
				harnessSessionId: "agent-1",
				sourceSessionId: source.sessionId,
				replacesSessionId: source.sessionId,
				cwd: "/tmp/workspace",
				prompts: [text("carry on")],
				pausedPrompts: [],
			});
		const first = resume();
		const second = resume();
		expect(second).toEqual(first);
		await waitFor(
			() => runtime.live.get(first.sessionId)?.turn?.status === "completed",
		);
		expect(captured.adapters[1]?.prompted).toEqual([text("carry on")]);
		await runtime.dispose();
	});

	test("prompts held for a start that never finishes are offered after a crash", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses, captured } = registryFrom([
			{ start: [], turns: [] },
			{ start: idleStart, turns: [completedTurn("t1")] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const resumed = before.commands.resumeSession({
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			harnessSessionId: "agent-1",
			cwd: "/tmp/workspace",
			prompts: [text("go")],
			pausedPrompts: [],
		});
		expect(before.live.get(resumed.sessionId)?.state.status).toBe("starting");

		const after = open();
		const offers = after.commands.listRecoveryOffers();
		expect(offers).toHaveLength(1);
		expect(offers[0]?.pending).toEqual([
			expect.objectContaining({ content: text("go") }),
		]);
		expect(offers[0]?.pending[0]?.itemId).toBeUndefined();

		const recovered = after.commands.resumeRecoveredSession({
			sessionId: resumed.sessionId,
			cwd: "/tmp/workspace",
		});
		expect(recovered.sessionId).toBe(resumed.sessionId);
		await waitFor(
			() => after.live.get(resumed.sessionId)?.turn?.status === "completed",
		);
		expect(captured.adapters[1]?.prompted).toEqual([text("go")]);
		expect(captured.factory.at(-1)?.resume).toMatchObject({ strict: true });

		await after.dispose();
		before.db.$client.close();
	});

	test("a caller asking for non-strict cannot weaken a used or unknown restore", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		create(runtime, {
			resume: { harnessSessionId: "agent-unknown", strict: false },
		});
		expect(captured.factory.at(-1)?.resume).toMatchObject({ strict: true });
		expect(captured.startResumes.at(-1)).toMatchObject({ strict: true });
		await runtime.dispose();
	});
});

describe("recovery through the chat router", () => {
	test("offers, resume and discard ride the router; a reused commandId conflicts", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [[{ kind: "turn", turn: turn("t1") }]] },
			{
				start: idleStart,
				turns: [completedTurn("c1"), completedTurn("c2")],
			},
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(() => before.live.get(sessionId)?.turn?.status === "running");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: text("and the docs"),
		});

		const after = open();
		const caller = createChatCallerFactory(
			createChatRouter(after, { resolveCwd: () => "/tmp/workspace" }),
		)({});
		const offers = await caller.listRecoveryOffers({
			workspaceId: "workspace-1",
		});
		expect(offers).toHaveLength(1);
		expect(offers[0]).toMatchObject({ sessionId, interrupted: true });

		let wrongWorkspace: unknown;
		try {
			await caller.resumeRecoveredSession({
				sessionId,
				workspaceId: "workspace-other",
			});
		} catch (error) {
			wrongWorkspace = error;
		}
		expect(wrongWorkspace).toMatchObject({ code: "NOT_FOUND" });

		const resumed = await caller.resumeRecoveredSession({
			sessionId,
			workspaceId: "workspace-1",
		});
		expect(resumed.sessionId).toBe(sessionId);
		await waitFor(
			() => after.live.get(sessionId)?.turn?.status === "completed",
		);
		expect(captured.adapters[1]?.prompted).toEqual([text("and the docs")]);

		const operation = after.commands
			.operationsForSession(sessionId)
			.find((entry) => entry.kind === "prompt");
		const discarded = await caller.discardRecoveryOperation({
			operationId: operation?.operationId as string,
		});
		expect(discarded?.operationId).toBe(operation?.operationId);

		const commandId = randomUUID();
		await caller.prompt({
			commandId,
			sessionId,
			clientId: "client-3",
			content: text("once"),
		});
		let conflict: unknown;
		try {
			await caller.prompt({
				commandId,
				sessionId,
				clientId: "client-3",
				content: text("twice"),
			});
		} catch (error) {
			conflict = error;
		}
		expect(conflict).toMatchObject({ code: "CONFLICT" });

		await after.dispose();
		before.db.$client.close();
	});
});

describe("reviewer regressions", () => {
	test("removal survives a lost response and rejects an edited replay after restart", async () => {
		const { harnesses } = registryFrom([{ start: idleStart, turns: [[]] }]);
		const dataDir = mkdtempSync(join(tmpdir(), "queue-replay-"));
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await before.live.require(sessionId).whenStarted();
		const send = (clientId: string) =>
			before.commands.prompt({
				sessionId,
				commandId: randomUUID(),
				clientId,
				content: text(clientId),
			});
		send("first");
		const { itemId } = send("second");
		const input = { sessionId, itemId, commandId: randomUUID() };
		before.commands.removeQueuedPrompt(input);
		await before.dispose();
		const after = open();
		expect(() => after.commands.removeQueuedPrompt(input)).not.toThrow();
		expect(() =>
			after.commands.removeQueuedPrompt({ ...input, itemId: "other" }),
		).toThrow(/different payload/);
		await after.dispose();
	});

	test("a lost asynchronous control acknowledgement cannot dispatch again after a restart", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
		]);
		const dataDir = mkdtempSync(join(tmpdir(), "control-replay-"));
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await before.live.require(sessionId).whenStarted();
		const adapter = captured.adapters[0];
		if (!adapter) throw new Error("no adapter");
		let calls = 0;
		adapter.steerSubagent = async () => {
			calls++;
			throw new Error("ack lost");
		};
		const input = {
			sessionId,
			commandId: randomUUID(),
			taskId: "task",
			content: text("work"),
		};
		await expect(before.commands.steerSubagent(input)).rejects.toThrow(
			"ack lost",
		);
		await before.dispose();
		const after = open();
		after.commands.continueSession({
			sessionId,
			harnessSessionId: "agent-1",
			cwd: "/tmp/workspace",
		});
		const other = captured.adapters[1];
		if (!other) throw new Error("no adapter");
		other.steerSubagent = adapter.steerSubagent;
		await expect(
			Promise.resolve().then(() => after.commands.steerSubagent(input)),
		).rejects.toThrow(/unknown|uncertain/);
		expect(calls).toBe(1);
		await after.dispose();
	});
	const resumeInput = () => ({
		commandId: randomUUID(),
		scopeId: "workspace-1",
		cwd: "/tmp/workspace",
		harness: FAKE_HARNESS,
		harnessSessionId: "agent-1",
		prompts: [text("ready")],
		pausedPrompts: [text("paused")],
	});

	test("repeating a resume after startup cannot enqueue either prompt again", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [[]] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const input = resumeInput();
		const first = runtime.commands.resumeSession(input);
		await runtime.live.require(first.sessionId).whenStarted();
		expect(runtime.commands.resumeSession(input)).toEqual(first);
		expect(
			runtime.commands.getQueue(first).prompts.map((p) => p.content),
		).toEqual([text("paused")]);
		expect(captured.adapters[0]?.prompted).toEqual([text("ready")]);
		expect(() =>
			runtime.commands.resumeSession({
				...input,
				prompts: [...input.prompts, text("extra")],
			}),
		).toThrow(/different payload/);
		await runtime.dispose();
	});

	test("a terminal reused in another workspace cannot inherit a failed resume", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: [{ kind: "session", session: { status: "dead" } }], turns: [] },
			{ start: idleStart, turns: [[]] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const failed = runtime.commands.resumeSession({
			...resumeInput(),
			terminalId: "same",
		});
		await runtime.live.require(failed.sessionId).whenStarted();
		const other = create(runtime, {
			scopeId: "other",
			terminalId: "same",
			resume: { harnessSessionId: "agent-1" },
		});
		await runtime.live.require(other.sessionId).whenStarted();
		expect(captured.adapters[1]?.prompted).toEqual([]);
		expect(runtime.commands.getQueue(other).prompts).toEqual([]);
		await runtime.dispose();
	});

	test("an idle status before a conflicting native id cannot confirm takeover", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [completedTurn("original")] },
			{
				start: [
					{ kind: "session", session: { status: "idle" } },
					{ kind: "session", session: { harnessSessionId: "wrong" } },
				],
				turns: [[]],
			},
		]);
		const runtime = createTestRuntime({ harnesses });
		const { sessionId } = create(runtime);
		await runtime.live.require(sessionId).whenStarted();
		runtime.commands.prompt({
			sessionId,
			commandId: randomUUID(),
			clientId: "first",
			content: text("first"),
		});
		await waitFor(
			() => runtime.live.require(sessionId).turn?.status === "completed",
		);
		await runtime.live.dispose(sessionId);
		const next = runtime.commands.resumeSession({
			...resumeInput(),
			sourceSessionId: sessionId,
		});
		await waitFor(
			() => runtime.live.require(next.sessionId).state.status === "dead",
		);
		expect(runtime.live.require(next.sessionId).hasStarted).toBe(false);
		expect(captured.adapters[1]?.prompted).toEqual([]);
		expect(runtime.sessions.get(sessionId)?.closedAt).toBeNull();
		await runtime.dispose();
	});

	test("a lost steer acknowledgement stays uncertain when its parent completes", async () => {
		const adapter = new ThrowingSteerHarness({
			start: idleStart,
			steer: true,
			turns: [[{ kind: "turn", turn: turn("t1") }]],
		});
		const { harnesses } = registryFrom([() => adapter]);
		const runtime = createTestRuntime({ harnesses });
		const { sessionId } = create(runtime);
		await runtime.live.require(sessionId).whenStarted();
		runtime.commands.prompt({
			sessionId,
			commandId: randomUUID(),
			clientId: "first",
			content: text("first"),
		});
		await waitFor(
			() => runtime.live.require(sessionId).turn?.status === "running",
		);
		runtime.commands.prompt({
			sessionId,
			commandId: randomUUID(),
			clientId: "steer",
			content: text("steer"),
			steer: { expectedTurnId: "t1" },
		});
		adapter.finishTurn();
		await waitFor(
			() => runtime.live.require(sessionId).turn?.status === "completed",
		);
		await runtime.live.dispose(sessionId);
		expect(
			runtime.commands.listRecoveryOffers()[0]?.uncertain.map((p) => p.content),
		).toEqual([text("steer")]);
		await runtime.dispose();
	});

	test("a changed source conflicts even on a settled fork", async () => {
		const adapter = new ForkingHarness({ start: idleStart, turns: [] });
		const { harnesses } = registryFrom([
			() => adapter,
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const { sessionId } = create(runtime);
		const input = { sessionId, cwd: "/tmp/workspace", commandId: randomUUID() };
		await runtime.commands.forkSession(input);
		await expect(
			runtime.commands.forkSession({ ...input, sessionId: randomUUID() }),
		).rejects.toThrow(/different payload/);
		await runtime.dispose();
	});

	test("a changed account cannot be restored directly through the runtime router", async () => {
		let revision: string | null = "original";
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [[{ kind: "turn", turn: turn("t1") }]] },
		]);
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const open = () =>
			createChatRuntime({
				dataDir,
				openDatabase: createBunChatDb,
				harnesses,
				identityRevision: () => revision,
			});
		const runtime = open();
		const { sessionId } = create(runtime, { agentConfigId: "work" });
		await runtime.live.require(sessionId).whenStarted();
		for (const clientId of ["first", "second"]) {
			runtime.commands.prompt({
				sessionId,
				commandId: randomUUID(),
				clientId,
				content: text(clientId),
			});
		}
		await waitFor(
			() => runtime.live.require(sessionId).turn?.status === "running",
		);
		revision = "changed";
		await runtime.dispose();
		const after = open();
		const caller = createChatCallerFactory(
			createChatRouter(after, { resolveCwd: () => "/tmp/workspace" }),
		)({});
		for (const current of ["changed", null, "original"]) {
			revision = current;
			await expect(
				caller.resumeRecoveredSession({
					sessionId,
					workspaceId: "workspace-1",
					accountConfirmed: current !== "original",
				}),
			).rejects.toMatchObject({ code: "CONFLICT" });
			expect(captured.adapters).toHaveLength(1);
			expect(
				after.commands.listRecoveryOffers()[0]?.pending.map((p) => p.content),
			).toEqual([text("second")]);
		}
		expect(after.commands.getSession({ sessionId }).recovery).toBe("resume");
		const resumed = await caller.resumeRecoveredSession({
			sessionId,
			workspaceId: "workspace-1",
			accountConfirmed: true,
		});
		expect(resumed.sessionId).toBe(sessionId);
		await after.live.require(sessionId).whenStarted();
		expect(captured.adapters[1]?.prompted).toEqual([text("second")]);
		await after.dispose();
	});

	test("a changed revision during native startup keeps the source and blocks dispatch", async () => {
		let revision = "original";
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
			{ start: idleStart, turns: [[]] },
		]);
		const runtime = createTestRuntime({
			harnesses,
			identityRevision: () => revision,
		});
		const { sessionId } = create(runtime, { agentConfigId: "work" });
		await runtime.live.require(sessionId).whenStarted();
		await runtime.live.dispose(sessionId);
		const next = runtime.commands.resumeSession({
			...resumeInput(),
			accountConfirmed: true,
			sourceSessionId: sessionId,
		});
		revision = "changed";
		expect(await runtime.live.require(next.sessionId).whenStarted()).toBe(
			false,
		);
		expect(captured.adapters[1]?.prompted).toEqual([]);
		expect(runtime.sessions.get(sessionId)?.closedAt).toBeNull();
		await runtime.dispose();
	});

	test("a discard while native resume is starting cancels the held prompt", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: [], turns: [] },
			{ start: idleStart, turns: [[]] },
		]);
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = before.commands.resumeSession({
			...resumeInput(),
			pausedPrompts: [],
		});
		await Promise.resolve();
		before.db.$client.close();
		const after = open();
		const operationId =
			after.commands.listRecoveryOffers()[0]?.pending[0]?.operationId;
		if (!operationId) throw new Error("missing held operation");
		after.commands.resumeRecoveredSession({ sessionId, cwd: "/tmp/workspace" });
		after.commands.discardRecoveryOperation({ operationId });
		await after.live.require(sessionId).whenStarted();
		expect(captured.adapters[1]?.prompted).toEqual([]);
		await after.dispose();
	});

	test("repeating a paused resume after host shutdown reattaches its one journal item", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
		]);
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const input = { ...resumeInput(), prompts: [] };
		const created = before.commands.resumeSession(input);
		await before.live.require(created.sessionId).whenStarted();
		const held = before.commands.getQueue(created);
		expect(held.prompts).toHaveLength(1);
		await before.dispose();
		const after = open();
		expect(after.commands.resumeSession(input)).toEqual(created);
		await after.live.require(created.sessionId).whenStarted();
		expect(after.commands.getQueue(created)).toEqual(held);
		expect(captured.adapters[1]?.prompted).toEqual([]);
		await after.dispose();
	});
	test("resolving config first keeps A's resume off B's live session", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
			{ start: idleStart, turns: [] },
			{ start: idleStart, turns: [completedTurn("t1")] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const a = create(runtime, { agentConfigId: "config-a" });
		await waitFor(() => runtime.live.get(a.sessionId)?.state.status === "idle");
		await runtime.live.dispose(a.sessionId);
		const b = create(runtime, {
			agentConfigId: "config-b",
			resume: { harnessSessionId: "agent-1" },
		});
		await waitFor(() => runtime.live.get(b.sessionId)?.state.status === "idle");

		const resumed = runtime.commands.resumeSession({
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			harnessSessionId: "agent-1",
			replacesSessionId: a.sessionId,
			cwd: "/tmp/workspace",
			prompts: [text("for A")],
			pausedPrompts: [],
		});
		expect(resumed.sessionId).toBe(a.sessionId);
		expect(runtime.sessions.get(resumed.sessionId)?.agentConfigId).toBe(
			"config-a",
		);
		await waitFor(
			() => runtime.live.get(resumed.sessionId)?.turn?.status === "completed",
		);
		expect(captured.adapters[1]?.prompted).toEqual([]);
		expect(captured.adapters[2]?.prompted).toEqual([text("for A")]);
		expect(runtime.live.get(b.sessionId)?.state.status).toBe("idle");
		expect(runtime.sessions.get(b.sessionId)?.closedAt).toBeNull();
		await runtime.dispose();
	});

	test("a strict restore that returns a different native id releases nothing and retires nothing", async () => {
		const otherStart: ScriptedEvent[] = [
			{
				kind: "session",
				session: { status: "idle", harnessSessionId: "agent-2" },
			},
		];
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [completedTurn("t1")] },
			{ start: otherStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const source = create(runtime);
		await waitFor(
			() => runtime.live.get(source.sessionId)?.state.status === "idle",
		);
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId: source.sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(
			() => runtime.live.get(source.sessionId)?.turn?.status === "completed",
		);
		await runtime.live.dispose(source.sessionId);

		const resumed = runtime.commands.resumeSession({
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			harnessSessionId: "agent-1",
			sourceSessionId: source.sessionId,
			replacesSessionId: source.sessionId,
			cwd: "/tmp/workspace",
			prompts: [text("carry on")],
			pausedPrompts: [],
		});
		await waitFor(
			() => runtime.live.get(resumed.sessionId)?.state.status === "dead",
		);
		expect(captured.adapters[1]?.prompted).toEqual([]);
		expect(runtime.sessions.get(source.sessionId)?.closedAt).toBeNull();
		const leaseKey = takeoverLeaseKey({
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			agentConfigId: null,
			harnessSessionId: "agent-1",
		});
		expect(runtime.takeovers.get(leaseKey)?.state).toBe("blocked");
		const offers = runtime.commands.listRecoveryOffers();
		expect(
			offers.flatMap((offer) => offer.pending.map((p) => p.content)),
		).toContainEqual(text("carry on"));
		await runtime.dispose();
	});

	test("a steer whose acknowledgement is lost stays out of the queue and reads uncertain after a crash", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const script = {
			start: idleStart,
			steer: true,
			turns: [[{ kind: "turn" as const, turn: turn("t1") }]],
		};
		const { harnesses } = registryFrom([
			() => new ThrowingSteerHarness(script),
			{ start: idleStart, turns: [] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(() => before.live.get(sessionId)?.turn?.status === "running");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: text("steer it"),
			steer: { expectedTurnId: "t1" },
		});
		await Bun.sleep(10);
		expect(before.live.require(sessionId).queueState.prompts).toEqual([]);

		const after = open();
		const offers = after.commands.listRecoveryOffers();
		expect(offers[0]?.pending.map((p) => p.content)).not.toContainEqual(
			text("steer it"),
		);
		expect(offers[0]?.uncertain.map((p) => p.content)).toContainEqual(
			text("steer it"),
		);
		await after.dispose();
		before.db.$client.close();
	});

	test("an explicitly declined steer goes back to the queue", async () => {
		const { harnesses } = registryFrom([
			{
				start: idleStart,
				steer: false,
				turns: [[{ kind: "turn", turn: turn("t1") }]],
			},
		]);
		const runtime = createTestRuntime({ harnesses });
		const { sessionId } = create(runtime);
		await waitFor(() => runtime.live.get(sessionId)?.state.status === "idle");
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(
			() => runtime.live.get(sessionId)?.turn?.status === "running",
		);
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: text("steer it"),
			steer: { expectedTurnId: "t1" },
		});
		await waitFor(
			() => runtime.live.require(sessionId).queueState.prompts.length === 1,
		);
		expect(
			runtime.live.require(sessionId).queueState.prompts[0]?.content,
		).toEqual(text("steer it"));
		await runtime.dispose();
	});

	test("adapter death preserves queued and paused prompts for recovery", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		let killable: KillableHarness | null = null;
		const { harnesses } = registryFrom([
			() => {
				killable = new KillableHarness({
					start: idleStart,
					turns: [[{ kind: "turn", turn: turn("t1") }]],
				});
				return killable;
			},
			{ start: idleStart, turns: [completedTurn("c1")] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(() => before.live.get(sessionId)?.turn?.status === "running");
		const queued = before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: text("and the docs"),
		});
		before.commands.cancelTurn({
			commandId: randomUUID(),
			sessionId,
			turnId: "t1",
			pauseQueue: true,
		});
		(killable as unknown as KillableHarness).kill();
		await waitFor(() => before.live.get(sessionId)?.state.status === "dead");
		const item = journalEnvelopes(before, sessionId)
			.flatMap(({ event }) =>
				event.type === "item" && event.item.id === queued.itemId
					? [event.item]
					: [],
			)
			.at(-1) as { queued?: boolean; discarded?: boolean } | undefined;
		expect(item?.queued).toBe(true);
		expect(item?.discarded).toBeUndefined();

		const after = open();
		const offers = after.commands.listRecoveryOffers();
		expect(offers[0]?.pending).toContainEqual(
			expect.objectContaining({
				content: text("and the docs"),
				paused: true,
			}),
		);
		await after.dispose();
		before.db.$client.close();
	});

	test("discarding a stopped queue writes the discard into the journal", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [[{ kind: "turn", turn: turn("t1") }]] },
			{ start: idleStart, turns: [] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(() => before.live.get(sessionId)?.turn?.status === "running");
		const queued = before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: text("and the docs"),
		});

		const after = open();
		const offer = after.commands.listRecoveryOffers()[0];
		const operationId = offer?.pending[0]?.operationId;
		expect(operationId).toBeString();
		after.commands.discardRecoveryOperation({
			operationId: operationId as string,
		});
		const latest = journalEnvelopes(after, sessionId)
			.flatMap(({ event }) =>
				event.type === "item" && event.item.id === queued.itemId
					? [event.item]
					: [],
			)
			.at(-1) as { queued?: boolean; discarded?: boolean } | undefined;
		expect(latest?.discarded).toBe(true);
		expect(latest?.queued).toBeUndefined();
		expect(
			after.commands.listRecoveryOffers().flatMap((entry) => entry.pending),
		).toEqual([]);
		after.commands.resumeRecoveredSession({
			sessionId,
			cwd: "/tmp/workspace",
		});
		await waitFor(() => after.live.get(sessionId)?.state.status === "idle");
		expect(captured.adapters[1]?.prompted).toEqual([]);
		await after.dispose();
		before.db.$client.close();
	});

	test("a createSession replay after a restart returns the original session", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-runtime-"));
		const { harnesses } = registryFrom([{ start: idleStart, turns: [] }]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const commandId = randomUUID();
		const input = {
			commandId,
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
		};
		const created = before.commands.createSession(input);
		await waitFor(
			() => before.live.get(created.sessionId)?.state.status === "idle",
		);

		const after = open();
		expect(after.commands.createSession(input)).toEqual(created);
		expect(after.sessions.list()).toHaveLength(1);
		await after.dispose();
		before.db.$client.close();
	});

	test("concurrent identical forks fork the agent once", async () => {
		let forking: ForkingHarness | null = null;
		const { harnesses } = registryFrom([
			() => {
				forking = new ForkingHarness({
					start: idleStart,
					turns: [completedTurn("t1")],
				});
				return forking;
			},
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const { sessionId } = create(runtime);
		await waitFor(() => runtime.live.get(sessionId)?.state.status === "idle");
		const commandId = randomUUID();
		const forkInput = { commandId, sessionId, cwd: "/tmp/workspace" };
		const [one, two] = await Promise.all([
			runtime.commands.forkSession(forkInput),
			runtime.commands.forkSession(forkInput),
		]);
		expect(one).not.toBeNull();
		expect(two).toEqual(one);
		expect((forking as unknown as ForkingHarness).forks).toBe(1);
		await runtime.dispose();
	});

	test("a takeover retires only rows under its own agent config", async () => {
		const failed = turn("t1", {
			status: "failed",
			error: { message: "agent exited", kind: "crashed" },
			completedAtMs: 2,
		});
		const { harnesses } = registryFrom([
			{
				start: idleStart,
				turns: [
					[
						{ kind: "turn", turn: turn("t1") },
						{ kind: "turn", turn: failed },
					],
				],
			},
			{ start: idleStart, turns: [] },
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const a = create(runtime, { agentConfigId: "config-a" });
		await waitFor(() => runtime.live.get(a.sessionId)?.state.status === "idle");
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId: a.sessionId,
			clientId: "client-1",
			content: text("build it"),
		});
		await waitFor(
			() => runtime.live.get(a.sessionId)?.turn?.status === "failed",
		);
		await runtime.live.dispose(a.sessionId);
		const b = create(runtime, { agentConfigId: "config-b" });
		await waitFor(() => runtime.live.get(b.sessionId)?.state.status === "idle");
		await runtime.live.dispose(b.sessionId);

		const replacement = create(runtime, {
			agentConfigId: "config-a",
			resume: {
				harnessSessionId: "agent-1",
				replacesSessionId: a.sessionId,
			},
		});
		expect(replacement.sessionId).not.toBe(a.sessionId);
		await waitFor(
			() => runtime.live.get(replacement.sessionId)?.state.status === "idle",
		);
		await waitFor(() => runtime.sessions.get(a.sessionId)?.closedAt != null);
		expect(runtime.sessions.get(b.sessionId)?.closedAt).toBeNull();
		await runtime.dispose();
	});

	test("without local mint evidence an empty journal does not prove unused", async () => {
		const { harnesses, captured } = registryFrom([
			{ start: idleStart, turns: [] },
		]);
		const runtime = createTestRuntime({ harnesses });
		const source = create(runtime);
		await waitFor(
			() => runtime.live.get(source.sessionId)?.state.status === "idle",
		);
		await runtime.live.dispose(source.sessionId);
		runtime.db
			.delete(chatOperations)
			.where(eq(chatOperations.sessionId, source.sessionId))
			.run();

		create(runtime, {
			resume: {
				harnessSessionId: "agent-1",
				replacesSessionId: source.sessionId,
			},
		});
		expect(captured.factory.at(-1)?.resume).toMatchObject({ strict: true });
		expect(captured.startResumes.at(-1)).toMatchObject({ strict: true });
		await runtime.dispose();
	});
});
