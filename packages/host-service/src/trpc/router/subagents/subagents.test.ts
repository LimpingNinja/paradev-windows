import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
	type ChatDb,
	type ChatRuntime,
	type ChatRuntimeOptions,
	createChatRuntime,
	DEFAULT_MIGRATIONS_FOLDER,
	FakeHarness,
	type FakeHarnessScript,
	type HarnessFactoryOptions,
	type HarnessStartOptions,
} from "@superset/chat-runtime";
import { agentMessage, turn, waitFor } from "@superset/chat-runtime/testing";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { HostDb } from "../../../db";
import * as schema from "../../../db/schema";
import { TerminalAgentStore } from "../../../terminal-agents";
import type { HostServiceContext } from "../../../types";
import { sessionsRouter } from "../sessions/sessions";
import {
	createSubagentsRouter,
	MAX_ACTIVE_SUBAGENTS_PER_PARENT,
	MAX_SUBAGENT_DEPTH,
	subagentsRouter,
} from "./subagents";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const OTHER_WORKSPACE = "22222222-2222-4222-8222-222222222222";

let runtime: ChatRuntime;
let runtimeOptions: ChatRuntimeOptions;
let chatDb: Database;
let db: HostDb;
let launches: HarnessFactoryOptions[];
let starts: HarnessStartOptions[];
let startModeId: string | null | undefined;
const adapters = new Map<string, ControlledHarness>();
let script: Pick<FakeHarnessScript, "turns">;
let caller: ReturnType<typeof subagentsRouter.createCaller>;
let sessions: ReturnType<typeof sessionsRouter.createCaller>;
let hostCtx: HostServiceContext;
let parentId: string;

class ControlledHarness extends FakeHarness {
	beginTurn(id: string) {
		this.emit({ kind: "turn", turn: turn(id) });
	}
}

async function restartFrom(image: Uint8Array) {
	await runtime.dispose();
	chatDb = Database.deserialize(image);
	runtime = createChatRuntime(runtimeOptions);
	runtime.commands.continueSession({
		sessionId: parentId,
		cwd: "/repo",
		harnessSessionId: `native-${parentId}`,
	});
	await waitFor(() => runtime.live.get(parentId)?.state.status === "idle");
}

function completedTurn(id: string, text: string) {
	return [
		{ kind: "turn" as const, turn: turn(id) },
		{ kind: "item" as const, item: agentMessage(`${id}-a`, text), turnId: id },
		{
			kind: "turn" as const,
			turn: turn(id, { status: "completed" as const, completedAtMs: 2 }),
		},
		{ kind: "session" as const, session: { status: "idle" as const } },
	];
}

beforeEach(async () => {
	adapters.clear();
	launches = [];
	starts = [];
	startModeId = undefined;
	script = {
		turns: [
			completedTurn("t1", "child done"),
			completedTurn("t2", "child again"),
			completedTurn("t3", "child third"),
		],
	};
	const sqlite = new Database(":memory:");
	db = drizzle(sqlite, { schema }) as unknown as HostDb;
	migrate(db as never, {
		migrationsFolder: resolve(import.meta.dir, "../../../../drizzle"),
	});
	db.insert(schema.projects).values({ id: "project", repoPath: "/repo" }).run();
	for (const id of [WORKSPACE, OTHER_WORKSPACE])
		db.insert(schema.workspaces)
			.values({
				id,
				projectId: "project",
				worktreePath: "/repo",
				branch: "main",
				name: "fixture",
			})
			.run();
	db.insert(schema.hostAgentConfigs)
		.values([
			{
				id: "claude-config",
				presetId: "claude",
				command: "claude",
				promptTransport: "argv",
				label: "Claude",
				displayOrder: 0,
			},
			{
				id: "second-config",
				presetId: "claude",
				command: "claude",
				promptTransport: "argv",
				label: "Claude work",
				displayOrder: 1,
			},
			{
				id: "opencode-config",
				presetId: "opencode",
				command: "opencode",
				promptTransport: "argv",
				label: "OpenCode",
				displayOrder: 2,
			},
			{
				id: "agy-config",
				presetId: "agy",
				command: "agy",
				promptTransport: "argv",
				label: "Agy",
				displayOrder: 3,
			},
		])
		.run();
	const terminalAgentStore = new TerminalAgentStore();
	chatDb = new Database(":memory:");
	runtimeOptions = {
		dataDir: "",
		openDatabase: () => {
			const chat = drizzle(chatDb);
			migrate(chat, { migrationsFolder: DEFAULT_MIGRATIONS_FOLDER });
			return chat as unknown as ChatDb;
		},
		observer: {
			started: (options) => {
				if (options.terminalId)
					terminalAgentStore.recordChatEvent({
						terminalId: options.terminalId,
						workspaceId: options.scopeId,
						agentId: "claude",
						chatSessionId: options.sessionId,
						eventType: "Stop",
						occurredAt: Date.now(),
					});
			},
			published() {},
			stopped() {},
		},
		harnesses: new Map([
			[
				"claude-acp",
				(options: HarnessFactoryOptions) => {
					launches.push(options);
					const harness = new ControlledHarness({
						start:
							startModeId === null
								? []
								: [
										{
											kind: "session",
											session: {
												status: "idle",
												harnessSessionId:
													options.resume?.harnessSessionId ??
													`native-${options.sessionId}`,
												modeId: startModeId ?? options.modeId ?? "default",
											},
										},
									],
						...script,
					});
					adapters.set(options.sessionId, harness);
					const start = harness.start.bind(harness);
					harness.start = (startOptions) => {
						starts.push(startOptions);
						return start(startOptions);
					};
					return harness;
				},
			],
			[
				"opencode-acp",
				(options: HarnessFactoryOptions) => {
					launches.push(options);
					const harness = new FakeHarness({
						start: [
							{
								kind: "session",
								session: {
									status: "idle",
									harnessSessionId: `native-${options.sessionId}`,
								},
							},
						],
						...script,
					});
					const start = harness.start.bind(harness);
					harness.start = (startOptions) => {
						starts.push(startOptions);
						return start(startOptions);
					};
					return harness;
				},
			],
			[
				"agy-acp",
				() => {
					throw new Error("agy is not installed");
				},
			],
		]),
	};
	runtime = createChatRuntime(runtimeOptions);
	const ctx = {
		db,
		runtime: { chat: () => runtime },
		terminalAgentStore,
		isAuthenticated: true,
	} as unknown as HostServiceContext;
	hostCtx = ctx;
	caller = subagentsRouter.createCaller(ctx);
	sessions = sessionsRouter.createCaller(ctx);
	parentId = (
		await sessions.create({ workspaceId: WORKSPACE, agent: "claude-config" })
	).sessionId;
	await waitFor(() => runtime.live.get(parentId)?.state.status === "idle");
});

afterEach(async () => {
	await runtime.dispose();
});

type CreateOverrides = Partial<{
	agent: string;
	prompt: string;
	model: string;
	effort: string;
	mode: string;
	title: string;
	commandId: string;
}>;

function createChild(overrides: CreateOverrides = {}) {
	return createChildOn(parentId, overrides);
}

function createChildOn(
	parentSessionId: string,
	overrides: CreateOverrides = {},
) {
	return caller.create({
		workspaceId: WORKSPACE,
		parentSessionId,
		agent: "claude-config",
		prompt: "Investigate the flaky test",
		...overrides,
	});
}

async function createParentInMode(modeId: string): Promise<string> {
	startModeId = modeId;
	try {
		const created = await sessions.create({
			workspaceId: WORKSPACE,
			agent: "claude-config",
		});
		await waitFor(
			() => runtime.live.get(created.sessionId)?.state.modeId === modeId,
		);
		return created.sessionId;
	} finally {
		startModeId = undefined;
	}
}

describe("subagents router", () => {
	test("a starting parent has no confirmed permission ceiling", async () => {
		startModeId = null;
		const parent = await sessions.create({
			workspaceId: WORKSPACE,
			agent: "claude-config",
			mode: "plan",
		});
		startModeId = undefined;
		const before = launches.length;
		await expect(
			createChildOn(parent.sessionId, { mode: "bypassPermissions" }),
		).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
		expect(launches).toHaveLength(before);
	});

	test("a follow-up cannot exceed the parent's current mode", async () => {
		const parent = await createParentInMode("bypassPermissions");
		const { childSessionId } = await createChildOn(parent, {
			mode: "bypassPermissions",
		});
		await waitFor(
			() => runtime.subagents.get(childSessionId)?.status === "idle",
		);
		await runtime.live.require(parent).setMode("plan");
		await waitFor(() => runtime.live.require(parent).state.modeId === "plan");
		await expect(
			caller.send({
				workspaceId: WORKSPACE,
				childSessionId,
				prompt: "Continue",
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(adapters.get(childSessionId)?.prompted).toHaveLength(1);
	});

	test("a full-access parent starts an OpenCode child with no mode override, follows up, then loses that right on downgrade", async () => {
		const fullParent = await createParentInMode("bypassPermissions");
		const launched = launches.length;
		await expect(
			createChildOn(fullParent, { agent: "opencode-config", mode: "plan" }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(launches.length).toBe(launched);
		const { childSessionId } = await createChildOn(fullParent, {
			agent: "opencode-config",
		});
		expect(starts.at(-1)?.modeId).toBeUndefined();
		await waitFor(
			() => runtime.subagents.get(childSessionId)?.status === "idle",
		);
		expect(
			await caller.send({
				workspaceId: WORKSPACE,
				childSessionId,
				prompt: "Continue",
			}),
		).toMatchObject({ deduped: false });
		await runtime.live.require(fullParent).setMode("plan");
		await waitFor(
			() =>
				runtime.live.require(fullParent).state.modeId === "plan" &&
				!runtime.live.require(fullParent).state.modeUnconfirmed,
		);
		await expect(
			caller.send({
				workspaceId: WORKSPACE,
				childSessionId,
				prompt: "Continue again",
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
	});

	test("send leaves stopped children for the owner's explicit recovery", async () => {
		const { childSessionId } = await createChild();
		await waitFor(
			() => runtime.subagents.get(childSessionId)?.status === "idle",
		);
		await runtime.commands.closeSession({ sessionId: childSessionId });
		const before = launches.length;
		const send = () =>
			caller.send({
				workspaceId: WORKSPACE,
				childSessionId,
				prompt: "Continue",
				commandId: "after-recovery",
			});
		await expect(send()).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringMatching(/owner.*resume/i),
		});
		expect(runtime.live.get(childSessionId)).toBeNull();
		expect(launches).toHaveLength(before);
		await sessions.resume({
			workspaceId: WORKSPACE,
			sessionId: childSessionId,
		});
		await waitFor(
			() => runtime.live.get(childSessionId)?.state.status === "idle",
		);
		expect(await send()).toMatchObject({ deduped: false });
		expect(adapters.get(childSessionId)?.prompted).toEqual([
			[{ type: "text", text: "Continue" }],
		]);
	});

	test("a prompt awaiting a turn occupies a slot on reactivation", async () => {
		script.turns = [completedTurn("first", "done"), []];
		const children: string[] = [];
		for (let i = 0; i <= MAX_ACTIVE_SUBAGENTS_PER_PARENT; i++) {
			const { childSessionId } = await createChild();
			await waitFor(
				() => runtime.subagents.get(childSessionId)?.status === "idle",
			);
			children.push(childSessionId);
		}
		const send = (childSessionId: string) =>
			caller.send({
				workspaceId: WORKSPACE,
				childSessionId,
				prompt: "Continue",
			});
		const [last, ...others] = children;
		if (!last) throw new Error("Missing child");
		await Promise.all(others.map(send));
		await expect(send(last)).rejects.toMatchObject({
			code: "TOO_MANY_REQUESTS",
		});
	});

	test("stop cancels a turn even when its start arrives late", async () => {
		script.turns = [[]];
		const { childSessionId } = await createChild();
		const child = runtime.live.require(childSessionId);
		expect(child.busy).toBe(true);
		const result = await caller.stop({
			workspaceId: WORKSPACE,
			childSessionId,
		});
		expect(result).toMatchObject({
			stopped: false,
			outcome: "cancel_requested",
		});
		adapters.get(childSessionId)?.beginTurn("late");
		await waitFor(() => child.turn?.status === "interrupted");
		expect(runtime.subscriptions.subscriberCount(childSessionId)).toBe(0);
	});

	test("retries distinguish multiline prompts from titles", async () => {
		const commandId = "multiline";
		await createChild({ commandId, prompt: "one\ntitle=two", title: "three" });
		await expect(
			createChild({ commandId, prompt: "one", title: "two\ntitle=three" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	test("abandoned reservations do not lock the parent after a crash", async () => {
		const create = runtime.commands.createSession.bind(runtime.commands);
		let image: Uint8Array | undefined;
		runtime.commands.createSession = (input) => {
			image ??= chatDb.serialize();
			return create(input);
		};
		const requests = Array.from(
			{ length: MAX_ACTIVE_SUBAGENTS_PER_PARENT },
			(_, i) => ({ commandId: `start-${i}` }),
		);
		await Promise.all(requests.map(createChild));
		if (!image) throw new Error("Missing pre-launch snapshot");
		await restartFrom(image);
		expect(runtime.sessions.listByScope(WORKSPACE)).toHaveLength(1);
		const child = await createChild(requests[0]);
		expect(child.parentSessionId).toBe(parentId);
		expect((await createChild()).parentSessionId).toBe(parentId);
	});

	test("a saved child without its initial prompt is not a successful retry", async () => {
		const prompt = runtime.commands.prompt.bind(runtime.commands);
		let image: Uint8Array | undefined;
		runtime.commands.prompt = (input) => {
			image ??= chatDb.serialize();
			return prompt(input);
		};
		const request = { commandId: "before-prompt" };
		const { childSessionId } = await createChild(request);
		if (!image) throw new Error("Missing pre-prompt snapshot");
		await restartFrom(image);
		const before = launches.length;
		await expect(createChild(request)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(runtime.subagents.get(childSessionId)).toBeNull();
		expect(launches).toHaveLength(before);
	});

	test("a saved prompt can be linked after a crash without a second dispatch", async () => {
		const link = runtime.subagents.link.bind(runtime.subagents);
		let image: Uint8Array | undefined;
		runtime.subagents.link = (input) => {
			image ??= chatDb.serialize();
			return link(input);
		};
		const request = { commandId: "after-prompt" };
		const first = await createChild(request);
		if (!image) throw new Error("Missing pre-link snapshot");
		await restartFrom(image);
		const before = launches.length;
		expect(await createChild(request)).toEqual(first);
		expect(launches).toHaveLength(before);
	});

	test("create starts a linked child session and journals the parent item", async () => {
		const created = await createChild({ title: "Flake hunt" });
		expect(created.parentSessionId).toBe(parentId);
		expect(created.parentItemId).toBeTruthy();

		await waitFor(
			() => runtime.subagents.get(created.childSessionId)?.status === "idle",
		);
		const listed = await caller.list({
			workspaceId: WORKSPACE,
			parentSessionId: parentId,
		});
		expect(listed).toEqual([
			{
				childSessionId: created.childSessionId,
				parentSessionId: parentId,
				parentItemId: created.parentItemId,
				title: "Flake hunt",
				agent: "claude-config",
				status: "idle",
				presetId: "claude",
				agentConfigId: "claude-config",
				needsInput: false,
				archived: false,
				canManage: true,
			},
		]);

		const parent = await sessions.read({
			workspaceId: WORKSPACE,
			sessionId: parentId,
		});
		const items = (parent.ok ? parent.envelopes : []).flatMap((envelope) =>
			envelope.event.type === "item" ? [envelope.event.item] : [],
		);
		const linked = items
			.filter((item) => item.id === created.parentItemId)
			.at(-1);
		expect(linked).toMatchObject({
			id: created.parentItemId,
			kind: "tool_call",
			toolName: "paradev_subagent",
			subagent: true,
			linkedSessionId: created.childSessionId,
			status: "completed",
		});

		const child = await caller.read({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
		});
		const texts = (child.ok ? child.envelopes : []).flatMap((envelope) =>
			envelope.event.type === "item" &&
			envelope.event.item.kind === "agent_message" &&
			"text" in envelope.event.item
				? [envelope.event.item.text]
				: [],
		);
		expect(texts).toContain("child done");
	});

	test("send prompts the child again and stop on an idle child is a no-op", async () => {
		const created = await createChild();
		await waitFor(
			() => runtime.subagents.get(created.childSessionId)?.status === "idle",
		);
		const stopped = await caller.stop({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
		});
		expect(stopped).toMatchObject({
			childSessionId: created.childSessionId,
			stopped: false,
			outcome: "already_idle",
		});

		await caller.send({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
			prompt: "Keep going",
		});
		await waitFor(() => {
			const page = runtime.commands.getItems({
				sessionId: created.childSessionId,
			});
			return (
				page.ok &&
				page.envelopes.some(
					(envelope) =>
						envelope.event.type === "item" &&
						envelope.event.item.kind === "agent_message" &&
						"text" in envelope.event.item &&
						envelope.event.item.text === "child again",
				)
			);
		});
	});

	test("stop cancels a running child turn and marks the link stopped", async () => {
		script.turns = [[{ kind: "turn", turn: turn("slow") }]];
		const created = await createChild();
		await waitFor(
			() =>
				runtime.live.get(created.childSessionId)?.turn?.status === "running",
		);
		const stopped = await caller.stop({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
		});
		expect(stopped.stopped).toBe(true);
		await waitFor(
			() => runtime.subagents.get(created.childSessionId)?.status === "stopped",
		);
		const listed = await caller.list({
			workspaceId: WORKSPACE,
			parentSessionId: parentId,
		});
		expect(listed[0]?.status).toBe("stopped");
	});

	test("create with the same commandId returns the same child, and a different agent conflicts", async () => {
		const first = await createChild({
			commandId: "33333333-3333-4333-8333-333333333333",
		});
		const launched = launches.length;
		const again = await createChild({
			commandId: "33333333-3333-4333-8333-333333333333",
		});
		expect(again).toEqual(first);
		expect(launches.length).toBe(launched);
		await expect(
			createChild({
				commandId: "33333333-3333-4333-8333-333333333333",
				agent: "second-config",
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	test("the parent and child must live in the workspace named", async () => {
		await expect(
			caller.create({
				workspaceId: OTHER_WORKSPACE,
				parentSessionId: parentId,
				agent: "claude-config",
				prompt: "go",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		const created = await createChild();
		await expect(
			caller.read({
				workspaceId: OTHER_WORKSPACE,
				childSessionId: created.childSessionId,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			caller.read({ workspaceId: WORKSPACE, childSessionId: parentId }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			caller.create({
				workspaceId: WORKSPACE,
				parentSessionId: parentId,
				agent: "no-such-agent",
				prompt: "go",
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	test("delegation stops at the depth limit", async () => {
		let parent = parentId;
		for (let depth = 1; depth <= MAX_SUBAGENT_DEPTH; depth++) {
			const created = await caller.create({
				workspaceId: WORKSPACE,
				parentSessionId: parent,
				agent: "claude-config",
				prompt: `level ${depth}`,
			});
			expect(runtime.subagents.depthOf(created.childSessionId)).toBe(depth);
			parent = created.childSessionId;
		}
		await expect(
			caller.create({
				workspaceId: WORKSPACE,
				parentSessionId: parent,
				agent: "claude-config",
				prompt: "too deep",
			}),
		).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
	});

	test("a child cannot start above its parent's mode, and no mode means ask", async () => {
		const parent = await createParentInMode("default");
		const launched = launches.length;
		await expect(
			createChildOn(parent, { mode: "bypassPermissions" }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			createChildOn(parent, { mode: "acceptEdits" }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			createChildOn(parent, { mode: "no-such-mode" }),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
		expect(launches.length).toBe(launched);

		const startedAt = starts.length;
		await createChildOn(parent);
		expect(starts[startedAt]?.modeId).toBe("default");
	});

	test("a full-access parent may ask for full access and passes its mode to a same-provider child; a plan parent gets a plan child", async () => {
		const fullParent = await createParentInMode("bypassPermissions");
		await createChildOn(fullParent, { mode: "bypassPermissions" });
		expect(starts.at(-1)?.modeId).toBe("bypassPermissions");
		await createChildOn(fullParent);
		expect(starts.at(-1)?.modeId).toBe("bypassPermissions");

		const planParent = await createParentInMode("plan");
		await expect(
			createChildOn(planParent, { mode: "default" }),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		await createChildOn(planParent);
		expect(starts.at(-1)?.modeId).toBe("plan");
	});

	test("a constrained parent cannot start a child on a provider without start modes", async () => {
		const launched = launches.length;
		await expect(
			createChild({ agent: "opencode-config" }),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(launches.length).toBe(launched);
	});

	test("an injected descriptor makes custom mode names usable through declared levels", async () => {
		const dynamic = createSubagentsRouter({
			providers: () => [
				{
					id: "opencode",
					harness: "opencode-acp",
					state: "ready",
					startModes: {
						modes: [
							{ id: "collaborate", permissionLevel: "ask" },
							{ id: "review", permissionLevel: "read-only" },
							{ id: "turbo" },
						],
						defaultModeId: "turbo",
					},
				},
			],
		}).createCaller(hostCtx);
		const launched = launches.length;
		await expect(
			dynamic.create({
				workspaceId: WORKSPACE,
				parentSessionId: parentId,
				agent: "opencode-config",
				prompt: "Dynamic work",
				mode: "turbo",
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(launches.length).toBe(launched);

		const created = await dynamic.create({
			workspaceId: WORKSPACE,
			parentSessionId: parentId,
			agent: "opencode-config",
			prompt: "Dynamic work",
		});
		expect(starts.at(-1)?.modeId).toBe("collaborate");
		const listed = await dynamic.list({
			workspaceId: WORKSPACE,
			parentSessionId: parentId,
		});
		expect(listed).toContainEqual(
			expect.objectContaining({
				childSessionId: created.childSessionId,
				presetId: "opencode",
				agentConfigId: "opencode-config",
			}),
		);
	});

	test("two creates with one key at once launch one child; the key binds every input", async () => {
		const launched = launches.length;
		const key = "44444444-4444-4444-8444-444444444444";
		const [first, second] = await Promise.all([
			createChild({ commandId: key }),
			createChild({ commandId: key }),
		]);
		expect(second).toEqual(first);
		expect(launches.length).toBe(launched + 1);
		await expect(
			createChild({ commandId: key, prompt: "A different task" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			createChild({ commandId: key, mode: "plan" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	test("a failed dispatch can be retried under the same key", async () => {
		const key = "55555555-5555-4555-8555-555555555555";
		await expect(
			createChild({ commandId: key, agent: "agy-config" }),
		).rejects.toThrow("agy is not installed");
		await expect(
			createChild({ commandId: key, agent: "agy-config" }),
		).rejects.toThrow("agy is not installed");
		const retry = await caller
			.create({
				workspaceId: WORKSPACE,
				parentSessionId: parentId,
				agent: "agy-config",
				prompt: "Investigate the flaky test",
				commandId: "55555555-5555-4555-8555-555555555556",
			})
			.catch((error: unknown) => error);
		expect(retry).toBeInstanceOf(Error);
	});

	test("send with one key prompts once, and the key is scoped to its child", async () => {
		const created = await createChild();
		const other = await createChild({ prompt: "Second child" });
		await waitFor(
			() => runtime.subagents.get(created.childSessionId)?.status === "idle",
		);
		const key = "66666666-6666-4666-8666-666666666666";
		const first = await caller.send({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
			prompt: "Keep going",
			commandId: key,
		});
		expect(first).toMatchObject({ deduped: false });
		const replay = await caller.send({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
			prompt: "Keep going",
			commandId: key,
		});
		expect(replay).toMatchObject({ deduped: true, itemId: first.itemId });
		await expect(
			caller.send({
				workspaceId: WORKSPACE,
				childSessionId: created.childSessionId,
				prompt: "Changed prompt",
				commandId: key,
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			caller.send({
				workspaceId: WORKSPACE,
				childSessionId: other.childSessionId,
				prompt: "Keep going",
				commandId: key,
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });

		const page = runtime.commands.getItems({
			sessionId: created.childSessionId,
		});
		const promptIds = new Set(
			(page.ok ? page.envelopes : []).flatMap((envelope) =>
				envelope.event.type === "item" &&
				envelope.event.item.kind === "user_message"
					? [envelope.event.item.id]
					: [],
			),
		);
		expect(promptIds.size).toBe(2);
	});

	test("stop pauses queued work behind a running turn", async () => {
		script.turns = [[{ kind: "turn", turn: turn("slow") }]];
		const created = await createChild();
		await waitFor(
			() =>
				runtime.live.get(created.childSessionId)?.turn?.status === "running",
		);
		await caller.send({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
			prompt: "Queued follow-up",
		});
		await waitFor(
			() =>
				(runtime.live.get(created.childSessionId)?.queueState.prompts.length ??
					0) > 0,
		);
		const stopped = await caller.stop({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
		});
		expect(stopped).toMatchObject({
			stopped: true,
			outcome: "paused_queue",
			queuePaused: true,
			queuedCount: 1,
		});
		const again = await caller.stop({
			workspaceId: WORKSPACE,
			childSessionId: created.childSessionId,
		});
		expect(again).toMatchObject({ stopped: false, outcome: "already_paused" });
	});

	test("list marks a child waiting for input separately from its running status", async () => {
		script.turns = [
			[
				{ kind: "turn", turn: turn("busy") },
				{
					kind: "session",
					session: { status: "awaiting_input", modelId: "test-model" },
				},
			],
		];
		const created = await createChild();
		await waitFor(
			() =>
				runtime.live.get(created.childSessionId)?.state.status ===
				"awaiting_input",
		);
		const listed = await caller.list({
			workspaceId: WORKSPACE,
			parentSessionId: parentId,
		});
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({
			childSessionId: created.childSessionId,
			status: "running",
			needsInput: true,
			archived: false,
			canManage: true,
			modelId: "test-model",
		});
	});

	test("detach makes the child standalone, survives create replay and restart, and keeps descendant depth", async () => {
		const request = { commandId: "detach-child" };
		const created = await createChild(request);
		const { childSessionId } = created;
		await waitFor(
			() => runtime.subagents.get(childSessionId)?.status === "idle",
		);
		const grandchild = await caller.create({
			workspaceId: WORKSPACE,
			parentSessionId: childSessionId,
			agent: "claude-config",
			prompt: "grandchild work",
		});
		await waitFor(
			() => runtime.subagents.get(grandchild.childSessionId)?.status === "idle",
		);
		expect(runtime.subagents.get(grandchild.childSessionId)?.depth).toBe(2);

		const before = await sessions.list({ workspaceId: WORKSPACE });
		expect(
			before.find((row) => row.sessionId === childSessionId)?.parentSessionId,
		).toBe(parentId);

		await expect(
			caller.detach({
				workspaceId: WORKSPACE,
				parentSessionId: grandchild.childSessionId,
				childSessionId,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			caller.detach({
				workspaceId: OTHER_WORKSPACE,
				parentSessionId: parentId,
				childSessionId,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });

		const detached = await caller.detach({
			workspaceId: WORKSPACE,
			parentSessionId: parentId,
			childSessionId,
		});
		expect(detached).toEqual({ ...created, detached: true });
		expect(
			await caller.list({ workspaceId: WORKSPACE, parentSessionId: parentId }),
		).toEqual([]);
		expect(runtime.subagents.get(grandchild.childSessionId)?.depth).toBe(1);
		expect(runtime.subagents.depthOf(childSessionId)).toBe(0);

		const after = await sessions.list({ workspaceId: WORKSPACE });
		expect(
			after.find((row) => row.sessionId === childSessionId)?.parentSessionId,
		).toBeNull();

		const launchesBefore = launches.length;
		expect(await createChild(request)).toEqual(created);
		expect(launches).toHaveLength(launchesBefore);
		expect(
			await caller.list({ workspaceId: WORKSPACE, parentSessionId: parentId }),
		).toEqual([]);

		await sessions.send({
			workspaceId: WORKSPACE,
			sessionId: childSessionId,
			prompt: "standalone now",
		});
		await waitFor(() =>
			(adapters.get(childSessionId)?.prompted ?? []).some((content) =>
				content.some(
					(part) => part.type === "text" && part.text === "standalone now",
				),
			),
		);

		const next = await caller.create({
			workspaceId: WORKSPACE,
			parentSessionId: childSessionId,
			agent: "claude-config",
			prompt: "fresh depth",
		});
		expect(runtime.subagents.get(next.childSessionId)?.depth).toBe(1);

		await restartFrom(chatDb.serialize());
		expect(
			await caller.list({ workspaceId: WORKSPACE, parentSessionId: parentId }),
		).toEqual([]);
		const listedAfterRestart = await sessions.list({ workspaceId: WORKSPACE });
		expect(
			listedAfterRestart.find((row) => row.sessionId === childSessionId)
				?.parentSessionId,
		).toBeNull();
	});

	test("archive closes a settled child as user-closed, keeps its transcript, and is idempotent", async () => {
		const { childSessionId } = await createChild();
		await waitFor(
			() => runtime.subagents.get(childSessionId)?.status === "idle",
		);

		await expect(
			caller.archive({
				workspaceId: WORKSPACE,
				parentSessionId: childSessionId,
				childSessionId,
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });

		const archived = await caller.archive({
			workspaceId: WORKSPACE,
			parentSessionId: parentId,
			childSessionId,
		});
		expect(archived).toEqual({
			childSessionId,
			parentSessionId: parentId,
			archived: true,
		});
		expect(runtime.sessions.get(childSessionId)?.closedByUser).toBe(true);
		expect(() =>
			runtime.commands.resumeRecoveredSession({
				sessionId: childSessionId,
				cwd: "/repo",
			}),
		).toThrow(/closed by the user/);
		expect(runtime.sessions.get(childSessionId)?.closedByUser).toBe(true);
		expect(runtime.live.get(childSessionId)).toBeNull();
		expect(
			await caller.list({ workspaceId: WORKSPACE, parentSessionId: parentId }),
		).toMatchObject([{ childSessionId, archived: true }]);

		const transcript = await caller.read({
			workspaceId: WORKSPACE,
			childSessionId,
		});
		expect(transcript.ok).toBe(true);
		const listed = await sessions.list({ workspaceId: WORKSPACE });
		expect(
			listed.find((row) => row.sessionId === childSessionId)?.parentSessionId,
		).toBe(parentId);

		await restartFrom(chatDb.serialize());
		expect(runtime.sessions.get(childSessionId)?.closedByUser).toBe(true);
		expect(
			await caller.archive({
				workspaceId: WORKSPACE,
				parentSessionId: parentId,
				childSessionId,
			}),
		).toEqual({ childSessionId, parentSessionId: parentId, archived: true });
	});

	test("archive refuses a child with a busy great-grandchild", async () => {
		const { childSessionId } = await createChild();
		await waitFor(
			() => runtime.subagents.get(childSessionId)?.status === "idle",
		);
		const grandchild = await caller.create({
			workspaceId: WORKSPACE,
			parentSessionId: childSessionId,
			agent: "claude-config",
			prompt: "grandchild work",
		});
		await waitFor(
			() => runtime.subagents.get(grandchild.childSessionId)?.status === "idle",
		);
		script.turns = [[{ kind: "turn", turn: turn("busy") }]];
		const greatGrandchild = await caller.create({
			workspaceId: WORKSPACE,
			parentSessionId: grandchild.childSessionId,
			agent: "claude-config",
			prompt: "great-grandchild work",
		});
		await waitFor(
			() =>
				runtime.live.get(greatGrandchild.childSessionId)?.turn?.status ===
				"running",
		);
		await expect(
			caller.archive({
				workspaceId: WORKSPACE,
				parentSessionId: parentId,
				childSessionId,
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(runtime.sessions.get(childSessionId)?.closedByUser).toBe(false);
		expect(runtime.live.get(greatGrandchild.childSessionId)?.turn?.status).toBe(
			"running",
		);
	});

	test("archive refuses an interrupted child waiting to recover after a restart", async () => {
		script.turns = [[{ kind: "turn", turn: turn("busy") }]];
		const { childSessionId } = await createChild();
		await waitFor(
			() => runtime.live.get(childSessionId)?.turn?.status === "running",
		);
		const image = chatDb.serialize();
		await runtime.dispose();
		chatDb = Database.deserialize(image);
		runtime = createChatRuntime(runtimeOptions);
		expect(
			runtime.commands.getSession({ sessionId: childSessionId }).recovery,
		).toBeDefined();
		await expect(
			caller.archive({
				workspaceId: WORKSPACE,
				parentSessionId: parentId,
				childSessionId,
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(runtime.sessions.get(childSessionId)?.closedByUser).toBe(false);
		expect(runtime.sessions.get(childSessionId)?.closedAt).toBeFalsy();
	});

	test("archive refuses a working child without interrupting it", async () => {
		script.turns = [[{ kind: "turn", turn: turn("busy") }]];
		const { childSessionId } = await createChild();
		await waitFor(
			() => runtime.live.get(childSessionId)?.turn?.status === "running",
		);
		await expect(
			caller.archive({
				workspaceId: WORKSPACE,
				parentSessionId: parentId,
				childSessionId,
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(runtime.live.get(childSessionId)?.turn?.status).toBe("running");
		expect(runtime.sessions.get(childSessionId)?.closedByUser).toBe(false);
	});

	test("queued starts fill the cap, and reactivating an idle child is capped too", async () => {
		const idleChild = await createChild();
		await waitFor(
			() => runtime.subagents.get(idleChild.childSessionId)?.status === "idle",
		);
		script.turns = [[{ kind: "turn", turn: turn("busy") }]];
		for (let index = 0; index < 8; index++) {
			await createChild({ prompt: `busy ${index}` });
		}
		await expect(createChild({ prompt: "one too many" })).rejects.toMatchObject(
			{
				code: "TOO_MANY_REQUESTS",
			},
		);
		await expect(
			caller.send({
				workspaceId: WORKSPACE,
				childSessionId: idleChild.childSessionId,
				prompt: "wake up",
			}),
		).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
	});
});
