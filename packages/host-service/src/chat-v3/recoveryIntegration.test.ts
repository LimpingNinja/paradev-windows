import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTINUE_PROMPT } from "@superset/chat/core";
import type { UserContent } from "@superset/chat/protocol";
import {
	type ChatRuntime,
	createChatRuntime,
	FakeHarness,
	type HarnessFactoryOptions,
	type HarnessRegistry,
	type ScriptedEvent,
} from "@superset/chat-runtime";
import {
	createBunChatDb,
	FAKE_HARNESS,
	turn,
	waitFor,
} from "@superset/chat-runtime/testing";
import { createClosedMidTurn } from "./closedMidTurn";
import {
	closedChatsOf,
	recordUnfinishedChats,
	restoreClosedChats,
	resumeUnfinishedChats,
	writeClosedChats,
} from "./resumeAfterUpdate";

const text = (value: string): UserContent[] => [{ type: "text", text: value }];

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

function registryFrom(
	scripts: ConstructorParameters<typeof FakeHarness>[0][],
): { harnesses: HarnessRegistry; adapters: FakeHarness[] } {
	const adapters: FakeHarness[] = [];
	let calls = 0;
	const harnesses: HarnessRegistry = new Map([
		[
			FAKE_HARNESS,
			(_options: HarnessFactoryOptions) => {
				const adapter = new FakeHarness(
					scripts[Math.min(calls++, scripts.length - 1)] ?? { turns: [] },
				);
				adapters.push(adapter);
				return adapter;
			},
		],
	]);
	return { harnesses, adapters };
}

function create(runtime: ChatRuntime) {
	return runtime.commands.createSession({
		commandId: randomUUID(),
		scopeId: "workspace-1",
		harness: FAKE_HARNESS,
		cwd: "/tmp/workspace",
	});
}

function hostQueue(
	runtime: ChatRuntime,
	closedChatsPath: string,
	keepsAccount?: () => boolean,
) {
	const chats = createClosedMidTurn({
		runtime: () => runtime,
		resolveCwd: () => "/tmp/workspace",
		persist: () => writeClosedChats(closedChatsPath, chats.pending()),
		...(keepsAccount ? { keepsAccount } : {}),
	});
	for (const chat of restoreClosedChats(closedChatsPath)) chats.add(chat);
	return chats;
}

describe("host queue over durable runtime operations", () => {
	test("only a confirmed retry can replace an unbound startup and deliver its work", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "host-unbound-"));
		const { harnesses, adapters } = registryFrom([
			{ start: [], turns: [[]] },
			{ start: idleStart, turns: [completedTurn("one"), completedTurn("two")] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		for (const clientId of ["uncertain", "queued"]) {
			before.commands.prompt({
				sessionId,
				commandId: randomUUID(),
				clientId,
				content: text(clientId),
			});
		}
		await Promise.resolve();
		before.db.$client.close();
		const after = open();
		const chats = hostQueue(after, join(dataDir, "closed.json"));
		chats.syncRuntimeOffers();
		expect(chats.blocked()[0]).toMatchObject({
			blocked: "ambiguous",
			requiresFreshStart: true,
			uncertainCount: 1,
			queuedCount: 1,
		});
		expect(await chats.resume()).toBe(0);
		expect(after.commands.getSession({ sessionId }).recovery).toBe("resend");
		expect(() =>
			after.commands.resumeRecoveredSession({
				sessionId,
				cwd: "/tmp/workspace",
				accountConfirmed: true,
				startFresh: true,
			}),
		).toThrow(/no native/);
		expect(await chats.retryBlocked(sessionId)).toBe(false);
		expect(() =>
			after.commands.createSession({
				commandId: randomUUID(),
				scopeId: "workspace-1",
				harness: FAKE_HARNESS,
				cwd: "/tmp/workspace",
				resume: { harnessSessionId: "agent-1", replacesSessionId: sessionId },
			}),
		).toThrow(/no native/);
		expect(() =>
			after.commands.resumeRecoveredSession({
				sessionId,
				cwd: "/tmp/workspace",
			}),
		).toThrow(/no native/);
		expect(adapters).toHaveLength(1);
		expect(await chats.retryBlocked(sessionId, true)).toBe(true);
		await waitFor(() => after.live.require(sessionId).turn?.id === "two");
		expect(adapters[1]?.prompted).toEqual([text("uncertain"), text("queued")]);
		expect(after.sessions.get(sessionId)?.harnessSessionId).toBe("agent-1");
		expect(chats.pending()).toEqual([]);
		expect(await chats.retryBlocked(sessionId)).toBe(false);
		await after.dispose();
	});
	async function queuedChat(
		restarts: ConstructorParameters<typeof FakeHarness>[0][],
		agentConfigId?: string,
	) {
		const dataDir = mkdtempSync(join(tmpdir(), "host-queue-"));
		const path = join(dataDir, "closed.json");
		const { harnesses, adapters } = registryFrom([
			{
				start: idleStart,
				turns: [[{ kind: "turn", turn: turn("first") }], []],
			},
			...restarts,
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = before.commands.createSession({
			commandId: randomUUID(),
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
			agentConfigId,
		});
		await before.live.require(sessionId).whenStarted();
		for (const clientId of ["first", "queued"]) {
			before.commands.prompt({
				sessionId,
				commandId: randomUUID(),
				clientId,
				content: text(clientId),
			});
			if (clientId === "first")
				await waitFor(
					() => before.live.require(sessionId).turn?.status === "running",
				);
		}
		const stop = async (pauseQueue: boolean) => {
			before.commands.cancelTurn({
				commandId: randomUUID(),
				sessionId,
				turnId: "first",
				pauseQueue,
			});
			await waitFor(
				() => before.live.require(sessionId).turn?.status === "interrupted",
			);
		};
		const crash = () => {
			writeClosedChats(path, closedChatsOf(before));
			before.db.$client.close();
			const after = open();
			return { after, chats: hostQueue(after, path) };
		};
		return { before, adapters, sessionId, open, stop, crash, path };
	}

	test("a replacement that dies on startup leaves the original queue recoverable", async () => {
		const { sessionId, crash } = await queuedChat([
			{ start: [{ kind: "session", session: { status: "dead" } }], turns: [] },
		]);
		const { after, chats } = crash();
		expect(after.commands.getSession({ sessionId }).recovery).toBe("resume");
		const replacement = after.commands.createSession({
			commandId: randomUUID(),
			scopeId: "workspace-1",
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
			resume: { harnessSessionId: "agent-1", replacesSessionId: sessionId },
		});
		expect(await after.live.require(replacement.sessionId).whenStarted()).toBe(
			false,
		);
		expect(after.sessions.get(sessionId)?.closedAt).toBeNull();
		expect(
			after.commands
				.listRecoveryOffers()
				.find((offer) => offer.sessionId === sessionId)
				?.pending.map((entry) => entry.content),
		).toEqual([text("queued")]);
		expect(chats.pending().some((chat) => chat.sessionId === sessionId)).toBe(
			true,
		);
		await after.dispose();
	});

	for (const path of ["direct", "native"] as const) {
		test(`${path} reopen before host recovery holds the original queued item`, async () => {
			const { sessionId, adapters, crash } = await queuedChat([
				{ start: idleStart, turns: [[]] },
			]);
			const { after, chats } = crash();
			const pending = after.commands.listRecoveryOffers()[0]?.pending[0];
			const opened =
				path === "direct"
					? after.commands.continueSession({
							sessionId,
							cwd: "/tmp/workspace",
							harnessSessionId: "agent-1",
						})
					: after.commands.createSession({
							commandId: randomUUID(),
							scopeId: "workspace-1",
							harness: FAKE_HARNESS,
							cwd: "/tmp/workspace",
							resume: { harnessSessionId: "agent-1" },
						});
			await after.live.require(opened.sessionId).whenStarted();
			expect(await chats.resume()).toBe(0);
			expect(after.commands.getQueue(opened)).toMatchObject({
				paused: true,
				prompts: [{ itemId: pending?.itemId, content: text("queued") }],
			});
			expect(adapters[1]?.prompted).toEqual([]);
			after.commands.resumeQueue({
				commandId: randomUUID(),
				sessionId: opened.sessionId,
			});
			expect(adapters[1]?.prompted).toEqual([text("queued")]);
			await after.dispose();
		});
	}

	test("a queued send awaiting its first turn is not safe to replay", async () => {
		const { adapters, stop, crash } = await queuedChat([
			{ start: idleStart, turns: [[]] },
		]);
		await stop(false);
		expect(adapters[0]?.prompted).toEqual([text("first"), text("queued")]);
		const { after, chats } = crash();
		expect(await chats.resume()).toBe(0);
		expect(chats.blocked()[0]?.uncertainCount).toBe(1);
		expect(adapters).toHaveLength(1);
		await after.dispose();
	});

	test("a stale snapshot taken before a completed turn cannot replay it", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "host-recovery-"));
		const path = join(dataDir, "closed.json");
		const { harnesses, adapters } = registryFrom([
			{ start: idleStart, turns: [completedTurn("one")] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });
		const before = open();
		const { sessionId } = create(before);
		await before.live.require(sessionId).whenStarted();
		before.commands.prompt({
			sessionId,
			clientId: "one",
			commandId: randomUUID(),
			content: text("complete"),
		});
		const snapshot = closedChatsOf(before);
		expect(snapshot[0]?.prompts).toEqual([text("complete")]);
		writeClosedChats(path, snapshot);
		await waitFor(
			() => before.live.require(sessionId).turn?.status === "completed",
		);
		await before.dispose();
		const after = open();
		const chats = hostQueue(after, path);
		expect(await chats.resume()).toBe(0);
		expect(adapters).toHaveLength(1);
		await after.dispose();
	});

	test("a second crash before the continue receipt never repeats the continue", async () => {
		const { adapters, sessionId, crash, open } = await queuedChat([
			{ start: idleStart, turns: [[]] },
		]);
		const { after, chats } = crash();
		await chats.resume();
		await after.live.require(sessionId).whenStarted();
		expect(adapters[1]?.prompted).toEqual([text(CONTINUE_PROMPT)]);
		after.db.$client.close();
		const again = open();
		expect(
			again.commands.listRecoveryOffers()[0]?.uncertain.map((p) => p.content),
		).toEqual([text(CONTINUE_PROMPT)]);
		again.commands.resumeRecoveredSession({
			sessionId,
			cwd: "/tmp/workspace",
			sendContinue: true,
		});
		await again.live.require(sessionId).whenStarted();
		expect(adapters[2]?.prompted).not.toContainEqual(text(CONTINUE_PROMPT));
		await again.dispose();
	});

	test("a saved queue cannot resurrect a discarded operation", async () => {
		const { adapters, sessionId, crash } = await queuedChat([
			{ start: idleStart, turns: [completedTurn("one"), completedTurn("two")] },
		]);
		const { after, chats } = crash();
		const operationId =
			after.commands.listRecoveryOffers()[0]?.pending[0]?.operationId;
		if (!operationId) throw new Error("missing queued operation");
		after.commands.discardRecoveryOperation({ operationId });
		await chats.resume();
		await waitFor(
			() => after.live.require(sessionId).turn?.status === "completed",
		);
		expect(adapters[1]?.prompted).toEqual([text(CONTINUE_PROMPT)]);
		await after.dispose();
	});

	test("retry after a failed start preserves a paused queue", async () => {
		const { sessionId, adapters, stop, crash } = await queuedChat([
			{ start: [{ kind: "session", session: { status: "dead" } }], turns: [] },
			{ start: idleStart, turns: [[]] },
		]);
		await stop(true);
		const { after, chats } = crash();
		await chats.resume();
		await after.live.require(sessionId).whenStarted();
		expect(chats.blocked()[0]?.pausedCount).toBe(1);
		expect(await chats.retryBlocked(sessionId, true)).toBe(true);
		await after.live.require(sessionId).whenStarted();
		expect(adapters[2]?.prompted).toEqual([]);
		expect(after.commands.getQueue({ sessionId })).toMatchObject({
			paused: true,
			prompts: [{ content: text("queued") }],
		});
		await after.dispose();
	});

	test("a fresh update claim is watched through startup and retired once", async () => {
		const { before, path, open, sessionId, adapters } = await queuedChat([
			{ start: idleStart, turns: [completedTurn("one"), completedTurn("two")] },
		]);
		const markerPath = `${path}.update`;
		writeFileSync(markerPath, JSON.stringify({ requestedAt: 100 }));
		recordUnfinishedChats(before, markerPath);
		await before.dispose();
		const after = open();
		const update = resumeUnfinishedChats({
			markerPath,
			runtime: () => after,
			resolveCwd: () => "/tmp/workspace",
			now: 101,
		});
		const chats = hostQueue(after, path);
		for (const chat of update.claimed) chats.add(chat);
		chats.syncRuntimeOffers();
		chats.reconcile();
		await waitFor(() => after.live.require(sessionId).turn?.id === "two");
		expect(chats.blocked()).toEqual([]);
		expect(chats.pending()).toEqual([]);
		expect(await chats.retryBlocked(sessionId)).toBe(false);
		expect(adapters[1]?.prompted).toEqual([
			text(CONTINUE_PROMPT),
			text("queued"),
		]);
		await after.dispose();
	});

	test("an explicit replacement cannot take another config's queue", async () => {
		const { sessionId, crash, adapters } = await queuedChat(
			[{ start: idleStart, turns: [[]] }],
			"config-a",
		);
		const { after } = crash();
		expect(() =>
			after.commands.createSession({
				commandId: randomUUID(),
				scopeId: "workspace-1",
				harness: FAKE_HARNESS,
				cwd: "/tmp/workspace",
				agentConfigId: "config-b",
				resume: { harnessSessionId: "agent-1", replacesSessionId: sessionId },
			}),
		).toThrow(/different agent config/);
		expect(adapters).toHaveLength(1);
		expect(after.commands.listRecoveryOffers()[0]?.pending).toHaveLength(1);
		await after.dispose();
	});

	test("a crashed chat's queued prompt runs once, in its own session, after one continue", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "host-recovery-"));
		const closedChatsPath = join(dataDir, "chat-closed-mid-turn.json");
		const { harnesses, adapters } = registryFrom([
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
		writeClosedChats(closedChatsPath, closedChatsOf(before));

		const after = open();
		const chats = hostQueue(after, closedChatsPath);
		expect(chats.list()).toEqual([
			expect.objectContaining({ sessionId, workspaceId: "workspace-1" }),
		]);
		expect(chats.blocked()).toEqual([]);

		expect(await chats.resume()).toBe(1);
		await waitFor(() => (adapters[1]?.prompted.length ?? 0) === 2);
		expect(adapters[1]?.prompted).toEqual([
			text(CONTINUE_PROMPT),
			text("and the docs"),
		]);
		await waitFor(() => chats.pending().length === 0);
		expect(restoreClosedChats(closedChatsPath)).toEqual([]);

		expect(await chats.resume()).toBe(0);
		expect(adapters[1]?.prompted).toHaveLength(2);
		expect(after.commands.listRecoveryOffers()).toEqual([]);

		await after.dispose();
		before.db.$client.close();
	});

	test("an uncertain prompt stays blocked until a consented retry sends it once as a linked prompt", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "host-recovery-"));
		const closedChatsPath = join(dataDir, "chat-closed-mid-turn.json");
		const { harnesses, adapters } = registryFrom([
			{ start: idleStart, turns: [[]] },
			{ start: idleStart, turns: [completedTurn("c1")] },
		]);
		const open = () =>
			createChatRuntime({ dataDir, openDatabase: createBunChatDb, harnesses });

		const before = open();
		const { sessionId } = create(before);
		await waitFor(() => before.live.get(sessionId)?.state.status === "idle");
		const sent = before.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: text("maybe sent"),
		});
		expect(sent.queued).toBe(false);
		writeClosedChats(closedChatsPath, closedChatsOf(before));

		const after = open();
		const chats = hostQueue(after, closedChatsPath);
		expect(chats.list()).toEqual([]);
		expect(chats.blocked()).toEqual([
			expect.objectContaining({
				sessionId,
				blocked: "ambiguous",
				uncertainCount: 1,
			}),
		]);
		expect(await chats.resume()).toBe(0);
		expect(adapters).toHaveLength(1);

		const factory = harnesses.get(FAKE_HARNESS);
		if (!factory) throw new Error("missing fixture");
		harnesses.delete(FAKE_HARNESS);
		expect(chats.blocked()[0]).toMatchObject({
			blocked: "missing-provider",
			uncertainCount: 1,
		});
		harnesses.set(FAKE_HARNESS, factory);
		expect(await chats.retryBlocked(sessionId)).toBe(false);
		expect(adapters).toHaveLength(1);
		expect(await chats.retryBlocked(sessionId, true)).toBe(true);
		await waitFor(() => (adapters[1]?.prompted.length ?? 0) === 1);
		expect(adapters[1]?.prompted).toEqual([text("maybe sent")]);
		await waitFor(() =>
			after.commands
				.operationsForSession(sessionId)
				.every((operation) => operation.state !== "uncertain"),
		);
		const operations = after.commands.operationsForSession(sessionId);
		const original = operations.find(
			(operation) => operation.itemId === sent.itemId,
		);
		expect(
			operations.find((operation) =>
				operation.clientId?.startsWith("host-retry:"),
			)?.retryOfOperationId,
		).toBe(original?.operationId);
		expect(
			operations.some((operation) => operation.state === "discarded"),
		).toBe(true);
		expect(
			operations.some(
				(operation) =>
					operation.kind === "prompt" &&
					(operation.clientId ?? "").startsWith("host-retry:"),
			),
		).toBe(true);
		await waitFor(() => chats.pending().length === 0);

		expect(await chats.retryBlocked(sessionId)).toBe(false);
		expect(adapters[1]?.prompted).toHaveLength(1);

		await after.dispose();
		before.db.$client.close();
	});

	test("a missing provider and a lost account both stay blocked, queues intact", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "host-recovery-"));
		const closedChatsPath = join(dataDir, "chat-closed-mid-turn.json");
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
		writeClosedChats(closedChatsPath, closedChatsOf(before));

		const withoutProvider = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses: new Map(),
		});
		const blockedByProvider = hostQueue(withoutProvider, closedChatsPath);
		expect(blockedByProvider.list()).toEqual([]);
		expect(blockedByProvider.blocked()).toEqual([
			expect.objectContaining({
				sessionId,
				blocked: "missing-provider",
				queuedCount: 1,
			}),
		]);
		expect(await blockedByProvider.resume()).toBe(0);
		expect(await blockedByProvider.retryBlocked(sessionId)).toBe(false);
		expect(blockedByProvider.blocked()).toHaveLength(1);
		expect(restoreClosedChats(closedChatsPath)).toHaveLength(1);
		await withoutProvider.dispose();

		const withProvider = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses,
		});
		const blockedByAccount = hostQueue(
			withProvider,
			closedChatsPath,
			() => false,
		);
		expect(blockedByAccount.blocked()).toEqual([
			expect.objectContaining({ sessionId, blocked: "account" }),
		]);
		expect(await blockedByAccount.resume()).toBe(0);
		expect(withProvider.live.get(sessionId)).toBeNull();
		expect(withProvider.commands.listRecoveryOffers()).toHaveLength(1);

		await withProvider.dispose();
		before.db.$client.close();
	});
});
