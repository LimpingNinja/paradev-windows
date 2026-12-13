import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CONTINUE_AFTER_UPDATE_PROMPT,
	CONTINUE_PROMPT,
} from "@superset/chat/core";
import type {
	ChatRuntime,
	RecoveryOffer,
	ResumeSessionInput,
	UnfinishedSession,
} from "@superset/chat-runtime";
import {
	closedChatsOf,
	RESUME_MARKER_MAX_AGE_MS,
	recordUnfinishedChats,
	restoreClosedChats,
	resumeUnfinishedChats,
	writeClosedChats,
} from "./resumeAfterUpdate";

const UNFINISHED: UnfinishedSession = {
	sessionId: "chat-1",
	scopeId: "workspace-1",
	harness: "claude-acp",
	harnessSessionId: "agent-1",
	terminalId: "terminal-1",
	modeId: "default",
	modelId: "opus",
	effortId: "high",
	fast: "on",
	interrupted: true,
	prompts: [[{ type: "text", text: "queued" }]],
	pausedPrompts: [],
};

function fakeRuntime(
	unfinished: UnfinishedSession[],
	options: {
		supports?: boolean;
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
	const sentPrompts: unknown[] = [];
	const runtime = {
		live: {
			unfinished: () => unfinished,
			supports: () => options.supports ?? true,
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
				return { sessionId: input.sessionId, epoch: "e" };
			},
			prompt: (input: { content: unknown }) => {
				sentPrompts.push(input.content);
				return { itemId: "item-x", queued: true };
			},
			resumeSession: (input: ResumeSessionInput) => {
				resumed.push(input);
				return { sessionId: "chat-2", epoch: "e" };
			},
		},
	} as unknown as ChatRuntime;
	return { runtime, resumed, recovered, sentPrompts };
}

const OFFER: RecoveryOffer = {
	sessionId: "chat-1",
	scopeId: "workspace-1",
	harness: "claude-acp",
	harnessSessionId: "agent-1",
	agentConfigId: null,
	epoch: "e",
	title: "Fix the flaky test",
	supported: true,
	interrupted: true,
	pending: [
		{ itemId: "i1", content: [{ type: "text", text: "queued" }], paused: false },
	],
	uncertain: [],
};

function markerIn(contents?: object): string {
	const markerPath = join(
		mkdtempSync(join(tmpdir(), "chat-resume-")),
		"m.json",
	);
	if (contents) writeFileSync(markerPath, JSON.stringify(contents));
	return markerPath;
}

describe("resuming chats after an update", () => {
	test("a chat cut off by the update continues on the next boot", () => {
		const markerPath = markerIn({ requestedAt: 1_000 });
		const { runtime, resumed } = fakeRuntime([UNFINISHED]);

		recordUnfinishedChats(runtime, markerPath);
		resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: (scopeId) => `/worktrees/${scopeId}`,
			now: 2_000,
		});

		expect(resumed).toEqual([
			{
				scopeId: "workspace-1",
				sourceSessionId: "chat-1",
				harness: "claude-acp",
				harnessSessionId: "agent-1",
				terminalId: "terminal-1",
				modeId: "default",
				modelId: "opus",
				effortId: "high",
				fast: "on",
				cwd: "/worktrees/workspace-1",
				prompts: [
					[{ type: "text", text: CONTINUE_AFTER_UPDATE_PROMPT }],
					[{ type: "text", text: "queued" }],
				],
				pausedPrompts: [],
			},
		]);
		expect(existsSync(markerPath)).toBe(false);
	});

	test("a runtime offer owns the marker chat: recovered in place, prompts not resent", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime, resumed, recovered, sentPrompts } = fakeRuntime([], {
			offers: [OFFER],
		});

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(resumed).toEqual([]);
		expect(recovered).toEqual([
			{ sessionId: "chat-1", cwd: "/worktree", sendContinue: true },
		]);
		expect(sentPrompts).toEqual([]);
		expect(result).toMatchObject({
			resumed: 1,
			claimed: [
				{
					sessionId: "chat-1",
					claim: { successorSessionId: "chat-1", via: "runtime" },
				},
			],
		});
	});

	test("a prompt the runtime calls uncertain is never resent by the marker path", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime, resumed, recovered } = fakeRuntime([], {
			offers: [
				{
					...OFFER,
					pending: [],
					uncertain: [
						{
							operationId: "op-1",
							content: [{ type: "text", text: "queued" }],
							paused: false,
						},
					],
				},
			],
		});

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(resumed).toEqual([]);
		expect(recovered).toEqual([]);
		expect(result.offer.map((chat) => chat.sessionId)).toEqual(["chat-1"]);
	});

	test("an uncertain operation with no offer still blocks the marker path", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime, resumed } = fakeRuntime([], {
			operations: [
				{
					operationId: "op-1",
					kind: "prompt",
					state: "uncertain",
					payloadJson: JSON.stringify({
						content: [{ type: "text", text: "queued" }],
					}),
				},
			],
		});

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(resumed).toEqual([]);
		expect(result.offer.map((chat) => chat.sessionId)).toEqual(["chat-1"]);
	});

	test("a pending claim in the marker comes back ambiguous, not resumed", () => {
		const markerPath = markerIn({
			requestedAt: 1_000,
			sessions: [
				{
					...UNFINISHED,
					claim: {
						successorSessionId: "chat-2",
						via: "resume",
						claimedAt: 1,
						state: "pending",
					},
				},
			],
		});
		const { runtime, resumed } = fakeRuntime([]);

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(resumed).toEqual([]);
		expect(result.claimed[0]?.claim?.state).toBe("ambiguous");
	});

	test("a chat whose agent config can no longer carry it is offered, not continued", () => {
		const markerPath = markerIn({ requestedAt: 1_000 });
		const { runtime, resumed } = fakeRuntime([UNFINISHED]);

		recordUnfinishedChats(runtime, markerPath);
		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: (scopeId) => `/worktrees/${scopeId}`,
			keepsAccount: () => false,
			now: 2_000,
		});

		expect(resumed).toEqual([]);
		expect(result.offer.map((chat) => chat.sessionId)).toEqual(["chat-1"]);
	});

	test("an entry that no longer parses does not stop the others", () => {
		const markerPath = markerIn({
			requestedAt: 1_000,
			sessions: [{ harness: "claude-acp" }, UNFINISHED],
		});
		const { runtime, resumed } = fakeRuntime([]);

		resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(resumed.map((input) => input.harnessSessionId)).toEqual(["agent-1"]);
	});

	test("a quit that was not for an update records nothing", () => {
		const markerPath = markerIn();
		recordUnfinishedChats(fakeRuntime([UNFINISHED]).runtime, markerPath);
		expect(existsSync(markerPath)).toBe(false);
	});

	test("a marker too old to resume hands its chats to the launch prompt", () => {
		const markerPath = markerIn({ requestedAt: 0, sessions: [UNFINISHED] });
		const { runtime, resumed } = fakeRuntime([]);

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: RESUME_MARKER_MAX_AGE_MS + 1,
		});

		expect(resumed).toEqual([]);
		expect(result.offer.map((chat) => chat.sessionId)).toEqual(["chat-1"]);
		expect(existsSync(markerPath)).toBe(false);
	});

	test("a resume that fails hands its chat to the launch prompt", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime } = fakeRuntime([]);
		(
			runtime.commands as unknown as { resumeSession: () => never }
		).resumeSession = () => {
			throw new Error("agent missing");
		};

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(result).toMatchObject({
			resumed: 0,
			offer: [{ sessionId: "chat-1" }],
		});
	});
});

describe("chats a quit cut off", () => {
	test("every chat with work left is recorded, queued prompts included", () => {
		const path = markerIn();
		const queuedOnly = {
			...UNFINISHED,
			sessionId: "chat-queued-only",
			interrupted: false,
		};
		writeClosedChats(
			path,
			closedChatsOf(fakeRuntime([UNFINISHED, queuedOnly]).runtime),
		);

		expect(restoreClosedChats(path)).toEqual([
			expect.objectContaining({
				sessionId: "chat-1",
				modelId: "opus",
				effortId: "high",
				fast: "on",
				interrupted: true,
			}),
			expect.objectContaining({
				sessionId: "chat-queued-only",
				interrupted: false,
				prompts: [[{ type: "text", text: "queued" }]],
			}),
		]);
	});

	test("no chats with work left removes the record", () => {
		const path = markerIn({ sessions: [UNFINISHED] });
		writeClosedChats(path, []);
		expect(existsSync(path)).toBe(false);
		expect(restoreClosedChats(path)).toEqual([]);
	});

	test("a record that piled up continues reads as one interruption", () => {
		const proceed = [{ type: "text", text: CONTINUE_PROMPT }];
		const queued = [{ type: "text", text: "queued" }];
		const path = markerIn({
			sessions: [
				{
					...UNFINISHED,
					interrupted: false,
					prompts: [queued, proceed, proceed, proceed],
				},
			],
		});
		expect(restoreClosedChats(path)).toEqual([
			expect.objectContaining({ interrupted: true, prompts: [queued] }),
		]);
	});

	test("a chat whose provider is gone is offered, not dropped", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime, resumed } = fakeRuntime([], { supports: false });

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(resumed).toEqual([]);
		expect(result.offer.map((chat) => chat.sessionId)).toEqual(["chat-1"]);
	});

	test("pending chats are stored before the marker is consumed", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime } = fakeRuntime([]);
		const markerPresentWhenStored: boolean[] = [];

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			persistPending: () => {
				markerPresentWhenStored.push(existsSync(markerPath));
			},
			now: 2_000,
		});

		expect(markerPresentWhenStored[0]).toBe(true);
		expect(existsSync(markerPath)).toBe(false);
		expect(result.claimed).toEqual([
			expect.objectContaining({
				sessionId: "chat-1",
				claim: expect.objectContaining({
					successorSessionId: "chat-2",
					state: "pending",
				}),
			}),
		]);
	});

	test("a failed pending store leaves the marker and dispatches nothing", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime, resumed } = fakeRuntime([]);

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			persistPending: () => {
				throw new Error("disk full");
			},
			now: 2_000,
		});

		expect(existsSync(markerPath)).toBe(true);
		expect(resumed).toEqual([]);
		expect(result.offer.map((chat) => chat.sessionId)).toEqual(["chat-1"]);
	});

	test("duplicate marker entries resume once, with their prompts merged", () => {
		const extra = [{ type: "text" as const, text: "extra" }];
		const markerPath = markerIn({
			requestedAt: 1_000,
			sessions: [
				UNFINISHED,
				{
					...UNFINISHED,
					modelId: "sonnet",
					prompts: [...UNFINISHED.prompts, extra],
				},
			],
		});
		const { runtime, resumed } = fakeRuntime([]);

		resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			now: 2_000,
		});

		expect(resumed).toHaveLength(1);
		expect(resumed[0]?.modelId).toBe("sonnet");
		expect(resumed[0]?.prompts).toEqual([
			[{ type: "text", text: CONTINUE_AFTER_UPDATE_PROMPT }],
			[{ type: "text", text: "queued" }],
			extra,
		]);
	});

	test("an account check that throws offers the chat instead of resuming it", () => {
		const markerPath = markerIn({ requestedAt: 1_000, sessions: [UNFINISHED] });
		const { runtime, resumed } = fakeRuntime([]);

		const result = resumeUnfinishedChats({
			markerPath,
			runtime: () => runtime,
			resolveCwd: () => "/worktree",
			keepsAccount: () => {
				throw new Error("config unreadable");
			},
			now: 2_000,
		});

		expect(resumed).toEqual([]);
		expect(result.offer.map((chat) => chat.sessionId)).toEqual(["chat-1"]);
	});

	test("attachment references and settings survive a closed-chats round trip", () => {
		const path = markerIn();
		const withAttachment = {
			...UNFINISHED,
			prompts: [
				[
					{ type: "text" as const, text: "see this" },
					{
						type: "attachment" as const,
						attachmentId: "att-1",
						name: "shot.png",
						mimeType: "image/png",
						sizeBytes: 10,
					},
				],
			],
		};
		writeClosedChats(path, closedChatsOf(fakeRuntime([withAttachment]).runtime));

		expect(restoreClosedChats(path)).toEqual([
			expect.objectContaining({
				effortId: "high",
				fast: "on",
				prompts: withAttachment.prompts,
			}),
		]);
	});

	test("a record from before queued prompts were kept still reads", () => {
		const path = markerIn({
			sessions: [
				{
					sessionId: "chat-1",
					scopeId: "w",
					harness: "claude-acp",
					harnessSessionId: "a",
				},
			],
		});
		expect(restoreClosedChats(path)).toEqual([
			expect.objectContaining({
				interrupted: true,
				prompts: [],
				pausedPrompts: [],
			}),
		]);
	});
});
