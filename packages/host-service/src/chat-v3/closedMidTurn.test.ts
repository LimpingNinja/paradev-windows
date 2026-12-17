import { describe, expect, test } from "bun:test";
import type {
	ChatRuntime,
	RecoveryOffer,
	ResumeSessionInput,
} from "@superset/chat-runtime";
import { createClosedMidTurn } from "./closedMidTurn";
import type { ClosedChat } from "./resumeAfterUpdate";

const CHAT: ClosedChat = {
	sessionId: "chat-1",
	scopeId: "workspace-1",
	harness: "claude-acp",
	harnessSessionId: "agent-1",
	terminalId: "terminal-1",
	modeId: "plan",
	modelId: "opus",
	effortId: "high",
	fast: "on",
	interrupted: true,
	prompts: [],
	pausedPrompts: [],
};

type Row = {
	closedAt: number;
	title: string;
	scopeId: string;
	harness: string;
	harnessSessionId: string | null;
	agentConfigId: string | null;
	status: string;
	closedByUser: boolean;
};

function row(partial: Partial<Row> = {}): Row {
	return {
		closedAt: 0,
		title: "Fix the flaky test",
		scopeId: "workspace-1",
		harness: "claude-acp",
		harnessSessionId: "agent-1",
		agentConfigId: null,
		status: "idle",
		closedByUser: false,
		...partial,
	};
}

type Live = {
	sessionId: string;
	scopeId: string;
	harness: string;
	agentConfigId: string | undefined;
	promptsSent: number;
	state: { status: string };
};

function liveSession(partial: Partial<Live> = {}): Live {
	return {
		sessionId: "chat-2",
		scopeId: "workspace-1",
		harness: "claude-acp",
		agentConfigId: undefined,
		promptsSent: 0,
		state: { status: "idle" },
		...partial,
	};
}

function fakeRuntime(
	rows: Record<string, Row>,
	options: {
		terminalLive?: Live | null;
		successorStatus?: string;
		successorId?: string;
		resumeThrows?: boolean;
		holdRelease?: boolean;
		offers?: RecoveryOffer[];
		operations?: {
			operationId: string;
			kind: string;
			state: string;
			payloadJson: string;
		}[];
	} = {},
) {
	const resumed: ResumeSessionInput[] = [];
	const recovered: {
		sessionId: string;
		cwd: string;
		sendContinue?: boolean;
	}[] = [];
	const sentPrompts: { commandId: string; content: unknown }[] = [];
	const discardedOps: string[] = [];
	const prompted: { sessionId: string; prompts: unknown[] }[] = [];
	const closed: string[] = [];
	const liveById = new Map<string, Live>();
	const releaseCallbacks: (() => void)[] = [];
	let supported = true;
	if (options.terminalLive)
		liveById.set(options.terminalLive.sessionId, options.terminalLive);

	const promptable = (live: Live) => ({
		...live,
		get state() {
			return live.state;
		},
		promptOnceStarted: (
			prompts: unknown[],
			_paused: unknown[],
			onReleased?: () => void,
		) => {
			prompted.push({ sessionId: live.sessionId, prompts });
			if (!onReleased) return;
			if (options.holdRelease) releaseCallbacks.push(onReleased);
			else onReleased();
		},
	});

	const runtime = {
		sessions: { get: (id: string) => rows[id] ?? null },
		live: {
			supports: () => supported,
			forTerminal: () =>
				options.terminalLive ? promptable(options.terminalLive) : null,
			get: (id: string) => {
				const live = liveById.get(id);
				return live ? promptable(live) : null;
			},
			require: (sessionId: string) => {
				const live = liveById.get(sessionId);
				if (!live) throw new Error("not running");
				return promptable(live);
			},
		},
		commands: {
			listRecoveryOffers: () => options.offers ?? [],
			operationsForSession: () => options.operations ?? [],
			resumeRecoveredSession: (input: {
				sessionId: string;
				cwd: string;
				sendContinue?: boolean;
			}) => {
				recovered.push(input);
				liveById.set(
					input.sessionId,
					liveSession({
						sessionId: input.sessionId,
						state: { status: options.successorStatus ?? "idle" },
					}),
				);
				return { sessionId: input.sessionId, epoch: "e" };
			},
			prompt: (input: { commandId: string; content: unknown }) => {
				sentPrompts.push(input);
				return { itemId: "item-x", queued: true };
			},
			discardRecoveryOperation: (input: { operationId: string }) => {
				discardedOps.push(input.operationId);
				return { state: "discarded" };
			},
			resumeSession: (input: ResumeSessionInput) => {
				if (options.resumeThrows) throw new Error("agent missing");
				resumed.push(input);
				const sessionId = options.successorId ?? "chat-2";
				rows[sessionId] = row({
					scopeId: input.scopeId,
					harness: input.harness,
					harnessSessionId: input.harnessSessionId,
				});
				liveById.set(
					sessionId,
					liveSession({
						sessionId,
						scopeId: input.scopeId,
						harness: input.harness,
						state: { status: options.successorStatus ?? "idle" },
					}),
				);
				return { sessionId, epoch: "e" };
			},
			closeSession: async ({ sessionId }: { sessionId: string }) => {
				closed.push(sessionId);
			},
		},
	} as unknown as ChatRuntime;
	return {
		runtime,
		resumed,
		recovered,
		sentPrompts,
		discardedOps,
		prompted,
		closed,
		rows,
		liveById,
		releaseCallbacks,
		setSupported: (value: boolean) => {
			supported = value;
		},
	};
}

function closedChats(
	runtime: ChatRuntime,
	options: {
		keepsAccount?: () => boolean;
		keepsAccountForRetry?: () => boolean;
		persist?: () => void;
	} = {},
) {
	const closed = createClosedMidTurn({
		runtime: () => runtime,
		resolveCwd: () => "/work",
		...options,
	});
	closed.add(CHAT);
	return closed;
}

describe("chats a quit cut off", () => {
	test("Resume continues the chat with its settings, once, and closes the old row after the successor starts", async () => {
		const { runtime, resumed, closed } = fakeRuntime({ "chat-1": row() });
		const chats = closedChats(runtime);

		expect(chats.list()).toEqual([
			{
				sessionId: "chat-1",
				workspaceId: "workspace-1",
				title: "Fix the flaky test",
			},
		]);
		expect(await chats.resume()).toBe(1);
		expect(await chats.resume()).toBe(0);

		expect(resumed).toEqual([
			expect.objectContaining({
				harnessSessionId: "agent-1",
				modeId: "plan",
				modelId: "opus",
				effortId: "high",
				fast: "on",
				replacesSessionId: "chat-1",
			}),
		]);
		expect(closed).toEqual(["chat-1"]);
		expect(chats.pending()).toEqual([]);
	});

	test("the old record stays until the successor has started", async () => {
		const fake = fakeRuntime(
			{ "chat-1": row() },
			{ successorStatus: "starting" },
		);
		const chats = closedChats(fake.runtime);

		expect(await chats.resume()).toBe(1);
		expect(fake.closed).toEqual([]);
		expect(chats.pending()).toEqual([
			expect.objectContaining({
				claim: expect.objectContaining({
					successorSessionId: "chat-2",
					state: "pending",
				}),
			}),
		]);
		expect(chats.list()).toEqual([]);
		expect(await chats.resume()).toBe(0);
		expect(fake.resumed).toHaveLength(1);

		const successor = fake.liveById.get("chat-2");
		if (successor) successor.state = { status: "idle" };
		expect(chats.reconcile()).toBe(1);
		expect(fake.closed).toEqual(["chat-1"]);
		expect(chats.pending()).toEqual([]);
	});

	test("a successor that keeps the same local id is never closed", async () => {
		const fake = fakeRuntime({ "chat-1": row() }, { successorId: "chat-1" });
		const chats = closedChats(fake.runtime);

		expect(await chats.resume()).toBe(1);
		expect(fake.closed).toEqual([]);
		expect(chats.pending()).toEqual([]);
	});

	test("a successor that dies makes the claim ambiguous, not retryable, until released", async () => {
		const fake = fakeRuntime({ "chat-1": row() }, { successorStatus: "dead" });
		const chats = closedChats(fake.runtime);

		expect(await chats.resume()).toBe(1);
		expect(chats.pending()[0]?.claim?.state).toBe("ambiguous");
		expect(chats.blocked()).toEqual([
			expect.objectContaining({ sessionId: "chat-1", blocked: "ambiguous" }),
		]);
		expect(await chats.resume()).toBe(0);
		expect(fake.resumed).toHaveLength(1);

		expect(chats.clearAmbiguousClaim("chat-1")).toBe(true);
		const successor = fake.liveById.get("chat-2");
		if (successor) successor.state = { status: "idle" };
		expect(await chats.resume()).toBe(1);
		expect(fake.resumed).toHaveLength(2);
	});

	test("a chat whose pane already reopened it is resumed where it is now", async () => {
		const fake = fakeRuntime(
			{
				"chat-1": row({ closedAt: 5 }),
				"chat-2": row(),
			},
			{ terminalLive: liveSession() },
		);
		const chats = closedChats(fake.runtime);

		expect(chats.list().map((chat) => chat.sessionId)).toEqual(["chat-2"]);
		expect(await chats.resume()).toBe(1);
		expect(fake.prompted.map((p) => p.sessionId)).toEqual(["chat-2"]);
		expect(fake.resumed).toEqual([]);
		expect(chats.pending()).toEqual([]);
	});

	test("held prompts keep the record until the reopened chat releases them", async () => {
		const fake = fakeRuntime(
			{
				"chat-1": row({ closedAt: 5 }),
				"chat-2": row(),
			},
			{
				terminalLive: liveSession({ state: { status: "starting" } }),
				holdRelease: true,
			},
		);
		const chats = closedChats(fake.runtime);

		expect(await chats.resume()).toBe(1);
		expect(chats.pending()).toHaveLength(1);
		expect(await chats.resume()).toBe(0);
		expect(fake.prompted).toHaveLength(1);

		for (const release of fake.releaseCallbacks) release();
		expect(chats.pending()).toEqual([]);
		expect(fake.closed).toEqual([]);
	});

	test("a terminal reused by another conversation is not resumed into", async () => {
		const fake = fakeRuntime(
			{
				"chat-1": row({ closedAt: 5 }),
				"chat-2": row({ harnessSessionId: "agent-other" }),
			},
			{ terminalLive: liveSession() },
		);
		const chats = closedChats(fake.runtime);

		expect(chats.list().map((chat) => chat.sessionId)).toEqual(["chat-1"]);
		expect(await chats.resume()).toBe(1);
		expect(fake.prompted).toEqual([]);
		expect(fake.resumed[0]?.terminalId).toBeUndefined();
		expect(fake.resumed[0]?.harnessSessionId).toBe("agent-1");
	});

	test("a chat someone already continued is not offered", () => {
		const fake = fakeRuntime(
			{
				"chat-1": row({ closedAt: 5, title: "x" }),
				"chat-2": row(),
			},
			{ terminalLive: liveSession({ promptsSent: 1 }) },
		);
		expect(closedChats(fake.runtime).list()).toEqual([]);
	});

	test("a missing provider blocks the offer without dropping the chat", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		fake.setSupported(false);
		const chats = closedChats(fake.runtime);

		expect(chats.list()).toEqual([]);
		expect(chats.blocked()).toEqual([
			expect.objectContaining({
				sessionId: "chat-1",
				blocked: "missing-provider",
			}),
		]);
		expect(await chats.resume()).toBe(0);
		expect(chats.pending()).toHaveLength(1);

		fake.setSupported(true);
		expect(chats.list()).toHaveLength(1);
		expect(await chats.resume()).toBe(1);
	});

	test("the account is revalidated when the resume runs, not only when listed", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		let keeps = true;
		const chats = closedChats(fake.runtime, {
			keepsAccount: () => keeps,
		});

		expect(chats.list()).toHaveLength(1);
		keeps = false;
		expect(await chats.resume()).toBe(0);
		expect(fake.resumed).toEqual([]);
		expect(chats.pending()).toHaveLength(1);
		expect(chats.blocked()[0]?.blocked).toBe("account");
	});

	test("attachment references in queued prompts reach the resume unchanged", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});
		const withAttachment = [
			{ type: "text" as const, text: "see this" },
			{
				type: "attachment" as const,
				attachmentId: "att-1",
				fileId: "123e4567-e89b-12d3-a456-426614174000",
				name: "shot.png",
				mimeType: "image/png",
				sizeBytes: 10,
			},
		];
		chats.add({ ...CHAT, interrupted: false, prompts: [withAttachment] });

		expect(await chats.resume()).toBe(1);
		expect(fake.resumed[0]?.prompts).toEqual([withAttachment]);
	});

	test("a chat with only queued prompts resumes with them, without being told to continue", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});
		const queued = [{ type: "text" as const, text: "then the docs" }];
		chats.add({
			...CHAT,
			interrupted: false,
			prompts: [queued],
			pausedPrompts: [],
		});

		expect(await chats.resume()).toBe(1);
		expect(fake.resumed[0]?.prompts).toEqual([queued]);
	});

	test("a chat with only a paused queue runs it when resumed", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});
		const queued = [{ type: "text" as const, text: "then the docs" }];
		chats.add({
			...CHAT,
			interrupted: false,
			prompts: [],
			pausedPrompts: [queued],
		});

		expect(await chats.resume()).toBe(1);
		expect(fake.resumed[0]).toMatchObject({
			prompts: [queued],
			pausedPrompts: [],
		});
	});

	test("resumes that overlap continue each chat once", async () => {
		const fake = fakeRuntime({
			"chat-1": row(),
			"chat-b": row({ harnessSessionId: "agent-b", title: "y" }),
		});
		const chats = closedChats(fake.runtime);
		chats.add({
			...CHAT,
			sessionId: "chat-b",
			harnessSessionId: "agent-b",
			terminalId: "terminal-b",
		});

		const counts = await Promise.all([
			chats.resume(),
			chats.resume(),
			chats.resume(),
		]);

		expect(counts).toEqual([2, 2, 2]);
		expect(fake.resumed.map((input) => input.replacesSessionId)).toEqual([
			"chat-1",
			"chat-b",
		]);
		expect(await chats.resume()).toBe(0);
	});

	test("duplicate records of one chat merge their prompts without repeats", () => {
		const fake = fakeRuntime({ "chat-1": row() });
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});
		const first = [{ type: "text" as const, text: "first" }];
		const second = [{ type: "text" as const, text: "second" }];
		chats.add({ ...CHAT, prompts: [first] });
		chats.add({ ...CHAT, modelId: "sonnet", prompts: [first, second] });

		expect(chats.pending()).toEqual([
			expect.objectContaining({
				modelId: "sonnet",
				prompts: [first, second],
			}),
		]);
	});

	test("a resume that fails keeps the chat to try again", async () => {
		const fake = fakeRuntime({ "chat-1": row() }, { resumeThrows: true });
		const chats = closedChats(fake.runtime);

		expect(await chats.resume()).toBe(0);
		expect(chats.list()).toHaveLength(1);
		expect(chats.pending()[0]?.claim).toBeUndefined();
	});

	test("Keep paused preserves every chat and its queues for a later launch", async () => {
		const fake = fakeRuntime(
			{ "chat-1": row() },
			{ successorStatus: "starting" },
		);
		const chats = closedChats(fake.runtime);

		expect(await chats.resume()).toBe(1);
		chats.keepPaused();
		expect(chats.pending()).toHaveLength(1);

		const plain = fakeRuntime({ "chat-1": row() });
		const persisted: string[] = [];
		const plainChats = createClosedMidTurn({
			runtime: () => plain.runtime,
			resolveCwd: () => "/work",
			persist: () => persisted.push("stored"),
		});
		const queued = [{ type: "text" as const, text: "later" }];
		plainChats.add({ ...CHAT, prompts: [queued], pausedPrompts: [queued] });
		plainChats.keepPaused();

		expect(persisted).toEqual(["stored"]);
		expect(plainChats.pending()).toEqual([
			expect.objectContaining({
				prompts: [queued],
				pausedPrompts: [queued],
			}),
		]);
		expect(await plainChats.resume()).toBe(1);
		expect(plain.resumed).toHaveLength(1);
	});

	test("blocked chats carry their reason, harness and queue counts", () => {
		const fake = fakeRuntime({ "chat-1": row() });
		fake.setSupported(false);
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});
		const queued = [{ type: "text" as const, text: "later" }];
		chats.add({ ...CHAT, prompts: [queued, queued], pausedPrompts: [queued] });

		expect(chats.blocked()).toEqual([
			{
				sessionId: "chat-1",
				workspaceId: "workspace-1",
				title: "Fix the flaky test",
				blocked: "missing-provider",
				harness: "claude-acp",
				queuedCount: 2,
				pausedCount: 1,
				uncertainCount: 0,
				interrupted: true,
			},
		]);
	});

	test("retrying a blocked chat resumes only that chat, once it can run", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		fake.setSupported(false);
		const chats = closedChats(fake.runtime);

		expect(await chats.retryBlocked("chat-1")).toBe(false);
		expect(await chats.retryBlocked("missing")).toBe(false);
		fake.setSupported(true);
		expect(await chats.retryBlocked("chat-1")).toBe(true);
		expect(fake.resumed).toHaveLength(1);
	});

	test("retrying an ambiguous chat sends it again, and discarding drops one chat only", async () => {
		const fake = fakeRuntime({ "chat-1": row() }, { successorStatus: "dead" });
		const chats = closedChats(fake.runtime);
		chats.add({
			...CHAT,
			sessionId: "chat-b",
			harnessSessionId: "agent-b",
			terminalId: "terminal-b",
		});
		fake.rows["chat-b"] = row({ harnessSessionId: "agent-b", title: "y" });

		expect(await chats.resume()).toBe(2);
		expect(chats.pending()[0]?.claim?.state).toBe("ambiguous");
		const successor = fake.liveById.get("chat-2");
		if (successor) successor.state = { status: "idle" };
		expect(await chats.retryBlocked("chat-1")).toBe(false);
		expect(await chats.retryBlocked("chat-1", true)).toBe(true);
		expect(fake.resumed).toHaveLength(3);

		expect(chats.discard("chat-b")).toBe(true);
		expect(chats.discard("chat-b")).toBe(false);
		expect(chats.pending().map((chat) => chat.sessionId)).toEqual(["chat-1"]);
	});

	test("a restored pending claim comes back ambiguous, visible and retryable", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});
		chats.add({
			...CHAT,
			claim: {
				successorSessionId: "chat-2",
				via: "resume",
				claimedAt: 1,
				state: "pending",
			},
		});

		expect(chats.pending()[0]?.claim?.state).toBe("ambiguous");
		expect(chats.blocked()[0]?.blocked).toBe("ambiguous");
		expect(await chats.retryBlocked("chat-1", true)).toBe(true);
		expect(fake.resumed).toHaveLength(1);
	});

	test("a runtime offer owns its session: no duplicate entry, resume, or prompt", async () => {
		const queued = [{ type: "text" as const, text: "and the docs" }];
		const held = [{ type: "text" as const, text: "held only in the record" }];
		const offer: RecoveryOffer = {
			sessionId: "chat-1",
			scopeId: "workspace-1",
			harness: "claude-acp",
			harnessSessionId: "agent-1",
			agentConfigId: null,
			epoch: "e",
			title: "Fix the flaky test",
			supported: true,
			interrupted: true,
			pending: [{ itemId: "i1", content: queued, paused: false }],
			uncertain: [],
		};
		const fake = fakeRuntime({ "chat-1": row() }, { offers: [offer] });
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});
		chats.add({ ...CHAT, prompts: [queued, held] });

		expect(chats.list()).toHaveLength(1);
		expect(await chats.resume()).toBe(1);
		expect(fake.resumed).toEqual([]);
		expect(fake.recovered).toEqual([
			{ sessionId: "chat-1", cwd: "/work", sendContinue: true },
		]);
		expect(fake.sentPrompts.map((prompt) => prompt.content)).toEqual([held]);
		expect(chats.pending()).toEqual([]);
	});

	test("an uncertain operation blocks every automatic path until a consented retry", async () => {
		const content = [{ type: "text" as const, text: "maybe sent" }];
		const operations = [
			{
				operationId: "op-1",
				kind: "prompt",
				state: "uncertain",
				payloadJson: JSON.stringify({ content }),
			},
		];
		const fake = fakeRuntime({ "chat-1": row() }, { operations });
		const chats = closedChats(fake.runtime);

		expect(chats.list()).toEqual([]);
		expect(chats.blocked()[0]).toMatchObject({
			blocked: "ambiguous",
			uncertainCount: 1,
		});
		expect(await chats.resume()).toBe(0);
		expect(fake.sentPrompts).toEqual([]);

		fake.liveById.set("chat-1", liveSession({ sessionId: "chat-1" }));
		expect(await chats.retryBlocked("chat-1")).toBe(false);
		expect(await chats.retryBlocked("chat-1", true)).toBe(true);
		expect(fake.sentPrompts.map((prompt) => prompt.content)).toEqual([content]);
		expect(fake.discardedOps).toEqual(["op-1"]);
		const firstCommand = fake.sentPrompts[0]?.commandId;
		expect(firstCommand).toBeString();
	});

	test("discarding a runtime-only offer discards its operations too", () => {
		const offer: RecoveryOffer = {
			sessionId: "chat-9",
			scopeId: "workspace-1",
			harness: "claude-acp",
			harnessSessionId: "agent-9",
			agentConfigId: null,
			epoch: "e",
			title: "Old work",
			supported: true,
			interrupted: false,
			pending: [
				{
					operationId: "op-9",
					content: [{ type: "text", text: "drop me" }],
					paused: false,
				},
			],
			uncertain: [],
		};
		const operations = [
			{
				operationId: "op-9",
				kind: "prompt",
				state: "pending",
				payloadJson: JSON.stringify({
					content: [{ type: "text", text: "drop me" }],
				}),
			},
		];
		const fake = fakeRuntime({}, { offers: [offer], operations });
		const chats = createClosedMidTurn({
			runtime: () => fake.runtime,
			resolveCwd: () => "/work",
		});

		expect(chats.list()).toHaveLength(1);
		expect(chats.discard("chat-9")).toBe(true);
		expect(fake.discardedOps).toContain("op-9");
		expect(chats.list()).toEqual([]);
	});

	test("an unproven identity blocks automatic resume but not an explicit retry", async () => {
		const fake = fakeRuntime({ "chat-1": row() });
		const chats = closedChats(fake.runtime, {
			keepsAccount: () => false,
			keepsAccountForRetry: () => true,
		});

		expect(chats.blocked()[0]?.blocked).toBe("account");
		expect(await chats.resume()).toBe(0);
		expect(await chats.retryBlocked("chat-1")).toBe(true);
		expect(fake.resumed).toHaveLength(1);
	});

	test("an operation conflict leaves the chat ambiguous instead of retryable", async () => {
		const fake = fakeRuntime({ "chat-1": row() }, { resumeThrows: true });
		(
			fake.runtime.commands as unknown as { resumeSession: () => never }
		).resumeSession = () => {
			const error = new Error(
				"command prompt:x was already used with a different payload",
			);
			error.name = "OperationConflictError";
			throw error;
		};
		const chats = closedChats(fake.runtime);

		expect(await chats.resume()).toBe(0);
		expect(chats.pending()[0]?.claim?.state).toBe("ambiguous");
		expect(chats.blocked()[0]?.blocked).toBe("ambiguous");
	});

	test("a terminal live session under another account is never selected", async () => {
		const fake = fakeRuntime(
			{
				"chat-1": row({ closedAt: 5, agentConfigId: "config-a" }),
				"chat-2": row({ agentConfigId: null }),
			},
			{ terminalLive: liveSession({ agentConfigId: undefined }) },
		);
		const chats = closedChats(fake.runtime);

		expect(chats.list().map((chat) => chat.sessionId)).toEqual(["chat-1"]);
		expect(await chats.resume()).toBe(1);
		expect(fake.prompted).toEqual([]);
		expect(fake.resumed[0]?.terminalId).toBeUndefined();
	});
});
