import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolCall, UserMessage } from "@superset/chat/protocol";
import { eq } from "drizzle-orm";
import { chatSubagentCommands, chatSubagentLinks } from "../../db";
import type { FakeHarnessScript } from "../../harness/fake";
import { FakeHarness } from "../../harness/fake";
import type { ChatRuntime } from "../../index";
import { createChatRuntime } from "../../index";
import type { HarnessRegistry } from "../../sessions";
import { agentMessage, approvalRequest, turn } from "../../testing/fixtures";
import { createBunChatDb, createTestRuntime } from "../../testing/testRuntime";
import {
	FAKE_HARNESS,
	fakeHarnessRegistry,
	journalEnvelopes,
	waitFor,
} from "../../testing/testUtils";
import {
	SUBAGENT_DELIVERY_CLIENT_PREFIX,
	subagentDeliveryClientId,
} from "./subagentLinks";

const SCOPE = "workspace-1";

const SCRIPT: FakeHarnessScript = {
	turns: [
		[
			{ kind: "turn", turn: turn("t1") },
			{ kind: "item", item: agentMessage("a1", "first result"), turnId: "t1" },
			{
				kind: "turn",
				turn: turn("t1", { status: "completed", completedAtMs: 2 }),
			},
			{ kind: "session", session: { status: "idle" } },
		],
		[
			{ kind: "turn", turn: turn("t2") },
			{ kind: "item", item: agentMessage("a2", "second result"), turnId: "t2" },
			{
				kind: "turn",
				turn: turn("t2", { status: "completed", completedAtMs: 4 }),
			},
			{ kind: "session", session: { status: "idle" } },
		],
		[
			{ kind: "turn", turn: turn("t3") },
			{
				kind: "turn",
				turn: turn("t3", {
					status: "failed",
					completedAtMs: 6,
					error: { message: "boom" },
				}),
			},
			{ kind: "session", session: { status: "idle" } },
		],
	],
};

function createSession(runtime: ChatRuntime): string {
	return runtime.commands.createSession({
		commandId: randomUUID(),
		scopeId: SCOPE,
		harness: FAKE_HARNESS,
		cwd: "/tmp/workspace",
	}).sessionId;
}

function prompt(runtime: ChatRuntime, sessionId: string, text: string) {
	runtime.commands.prompt({
		commandId: randomUUID(),
		sessionId,
		clientId: `test:${randomUUID()}`,
		content: [{ type: "text", text }],
	});
}

function parentItems(runtime: ChatRuntime, parentId: string, itemId: string) {
	return journalEnvelopes(runtime, parentId).flatMap((envelope) =>
		envelope.event.type === "item" && envelope.event.item.id === itemId
			? [envelope.event.item as ToolCall]
			: [],
	);
}

function linkChild(
	runtime: ChatRuntime,
	parentId: string,
	childId: string,
	overrides: { commandId?: string; depth?: number; itemId?: string } = {},
) {
	return runtime.subagents.link({
		childSessionId: childId,
		parentSessionId: parentId,
		parentItemId: overrides.itemId ?? "item-1",
		parentTurnId: "parent-turn-1",
		scopeId: SCOPE,
		agent: "fake-agent",
		title: "Investigate the thing",
		prompt: "Investigate the thing",
		depth: overrides.depth ?? 1,
		commandId: overrides.commandId,
	});
}

function newRuntime() {
	const { harnesses } = fakeHarnessRegistry(SCRIPT);
	return createTestRuntime({ harnesses });
}

function registryByOrder(scripts: FakeHarnessScript[]): {
	harnesses: HarnessRegistry;
	adapters: FakeHarness[];
} {
	const adapters: FakeHarness[] = [];
	const harnesses: HarnessRegistry = new Map([
		[
			FAKE_HARNESS,
			() => {
				const adapter = new FakeHarness(
					scripts[adapters.length] ?? scripts.at(-1) ?? SCRIPT,
				);
				adapters.push(adapter);
				return adapter;
			},
		],
	]);
	return { harnesses, adapters };
}

function promptedTexts(adapter: FakeHarness | undefined): string[] {
	return (adapter?.prompted ?? []).map((content) =>
		content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
	);
}

function deliveryMessages(
	runtime: ChatRuntime,
	parentId: string,
	childId: string,
): UserMessage[] {
	const prefix = `${SUBAGENT_DELIVERY_CLIENT_PREFIX}${childId}:`;
	const byId = new Map<string, UserMessage>();
	for (const envelope of journalEnvelopes(runtime, parentId)) {
		if (envelope.event.type !== "item") continue;
		const item = envelope.event.item as UserMessage;
		if (item.kind === "user_message" && item.clientId?.startsWith(prefix)) {
			byId.set(item.id, item);
		}
	}
	return [...byId.values()];
}

describe("SubagentLinks", () => {
	test("link journals a running paradev_subagent item on the parent", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId, { commandId: "cmd-1" });

		const items = parentItems(runtime, parentId, "item-1");
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			kind: "tool_call",
			toolName: "paradev_subagent",
			status: "running",
			subagent: true,
			subagentStatus: "running",
			linkedSessionId: childId,
			content: [{ type: "text", text: "Investigate the thing" }],
		});
		expect(runtime.subagents.listForParent(SCOPE, parentId)).toEqual([
			{
				childSessionId: childId,
				parentSessionId: parentId,
				parentItemId: "item-1",
				title: "Investigate the thing",
				agent: "fake-agent",
				status: "running",
			},
		]);
		expect(runtime.subagents.byCommandId("cmd-1")?.childSessionId).toBe(
			childId,
		);
		expect(runtime.subagents.depthOf(childId)).toBe(1);
		expect(runtime.subagents.depthOf(parentId)).toBe(0);
		expect(runtime.subagents.activeCount(parentId)).toBe(1);
		await runtime.dispose();
	});

	test("a finished child turn completes the parent item once, with the result", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		prompt(runtime, childId, "go");

		await waitFor(() => runtime.subagents.get(childId)?.status === "idle");
		runtime.subagents.reconcile(childId);
		runtime.subagents.reconcile(childId);

		const items = parentItems(runtime, parentId, "item-1");
		const completed = items.filter((item) => item.status === "completed");
		expect(completed).toHaveLength(1);
		expect(completed[0]).toMatchObject({
			subagentStatus: "idle",
			linkedSessionId: childId,
			rawOutput: {
				childSessionId: childId,
				status: "idle",
				result: "first result",
			},
		});
		expect(completed[0]?.completedAtMs).toBeNumber();
		expect(runtime.subagents.activeCount(parentId)).toBe(0);
		await runtime.dispose();
	});

	test("a later prompt runs and completes again under the same item", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		prompt(runtime, childId, "go");
		await waitFor(() => runtime.subagents.get(childId)?.status === "idle");

		prompt(runtime, childId, "again");
		await waitFor(
			() =>
				parentItems(runtime, parentId, "item-1").filter(
					(item) => item.status === "completed",
				).length === 2,
		);
		const items = parentItems(runtime, parentId, "item-1");
		expect(items.at(-1)).toMatchObject({
			rawOutput: { result: "second result" },
		});
		expect(items.filter((item) => item.status === "running").length).toBe(2);
		await runtime.dispose();
	});

	test("a failed child turn fails the link and the parent item", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		prompt(runtime, childId, "one");
		await waitFor(() => runtime.subagents.get(childId)?.status === "idle");
		prompt(runtime, childId, "two");
		await waitFor(
			() =>
				parentItems(runtime, parentId, "item-1").filter(
					(item) => item.status === "completed",
				).length === 2,
		);
		prompt(runtime, childId, "three");
		await waitFor(() => runtime.subagents.get(childId)?.status === "failed");

		const items = parentItems(runtime, parentId, "item-1");
		expect(items.at(-1)).toMatchObject({
			status: "failed",
			subagentStatus: "failed",
		});
		expect(items.at(-1)?.rawOutput).toEqual({
			childSessionId: childId,
			childTurnId: "t3",
			status: "failed",
			error: "boom",
		});
		await runtime.dispose();
	});

	test("linking after the turn already finished still completes the item", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		prompt(runtime, childId, "go");
		await waitFor(() => runtime.sessions.get(childId)?.status === "idle");

		const link = linkChild(runtime, parentId, childId);
		expect(link.status).toBe("idle");
		const items = parentItems(runtime, parentId, "item-1");
		expect(items.map((item) => item.status)).toEqual(["running", "completed"]);
		await runtime.dispose();
	});

	test("a child whose journal is gone fails instead of running forever", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		await runtime.commands.closeSession({ sessionId: childId });
		runtime.journal.discard(childId);

		expect(runtime.subagents.listForParent(SCOPE, parentId)).toMatchObject([
			{ childSessionId: childId, status: "failed" },
		]);
		await runtime.dispose();
	});

	test("links persist across a restart without a second completion", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-subagents-"));
		const { harnesses } = fakeHarnessRegistry(SCRIPT);
		const first = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses,
		});
		const parentId = createSession(first);
		const childId = createSession(first);
		linkChild(first, parentId, childId);
		prompt(first, childId, "go");
		await waitFor(() => first.subagents.get(childId)?.status === "idle");
		const before = parentItems(first, parentId, "item-1").length;
		await first.dispose();

		const second = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses: fakeHarnessRegistry(SCRIPT).harnesses,
		});
		expect(second.subagents.listForParent(SCOPE, parentId)).toMatchObject([
			{ childSessionId: childId, status: "idle" },
		]);
		expect(parentItems(second, parentId, "item-1")).toHaveLength(before);
		await second.dispose();
	});

	test("a live parent agent receives the first and second completions once each", async () => {
		const { harnesses, adapters } = fakeHarnessRegistry(SCRIPT);
		const runtime = createTestRuntime({ harnesses });
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		prompt(runtime, childId, "go");

		await waitFor(() => promptedTexts(adapters[0]).length === 1);
		expect(promptedTexts(adapters[0])[0]).toContain("first result");
		expect(promptedTexts(adapters[0])[0]).toContain(
			"finished with status idle",
		);
		runtime.subagents.reconcile(childId);
		expect(runtime.subagents.deliverPendingForParent(parentId)).toBe(0);
		expect(promptedTexts(adapters[0])).toHaveLength(1);

		prompt(runtime, childId, "again");
		await waitFor(() => promptedTexts(adapters[0]).length === 2);
		expect(promptedTexts(adapters[0])[1]).toContain("second result");
		expect(promptedTexts(adapters[0])[1]).not.toContain("first result");

		const running = parentItems(runtime, parentId, "item-1").filter(
			(item) => item.status === "running",
		);
		expect(running).toHaveLength(2);
		expect(running[1]?.rawOutput).toBeUndefined();
		expect(running[1]?.completedAtMs).toBeUndefined();
		expect(
			deliveryMessages(runtime, parentId, childId).map((item) => item.clientId),
		).toEqual([
			subagentDeliveryClientId(childId, "t1"),
			subagentDeliveryClientId(childId, "t2"),
		]);
		await runtime.dispose();
	});

	test("a completion queues behind a parent turn waiting on approval", async () => {
		const parentScript: FakeHarnessScript = {
			turns: [
				[
					{ kind: "turn", turn: turn("p1") },
					{ kind: "item", item: approvalRequest("ap1"), turnId: "p1" },
					{
						kind: "turn",
						turn: turn("p1", { status: "completed", completedAtMs: 2 }),
					},
					{ kind: "session", session: { status: "idle" } },
				],
				[
					{ kind: "turn", turn: turn("p2") },
					{
						kind: "item",
						item: agentMessage("pa", "parent ack"),
						turnId: "p2",
					},
					{
						kind: "turn",
						turn: turn("p2", { status: "completed", completedAtMs: 4 }),
					},
					{ kind: "session", session: { status: "idle" } },
				],
			],
		};
		const { harnesses, adapters } = registryByOrder([parentScript, SCRIPT]);
		const runtime = createTestRuntime({ harnesses });
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		prompt(runtime, parentId, "work");
		await waitFor(() => runtime.live.get(parentId)?.turn?.status === "running");
		linkChild(runtime, parentId, childId);
		prompt(runtime, childId, "go");
		await waitFor(() => runtime.subagents.get(childId)?.status === "idle");

		expect(promptedTexts(adapters[0])).toHaveLength(1);
		const queued = runtime.live.get(parentId)?.queueState.prompts ?? [];
		expect(queued).toHaveLength(1);
		expect(queued[0]?.clientId).toBe(subagentDeliveryClientId(childId, "t1"));
		expect(deliveryMessages(runtime, parentId, childId)[0]?.queued).toBe(true);

		runtime.commands.respondToApproval({
			commandId: randomUUID(),
			sessionId: parentId,
			approvalId: "ap1",
			decision: { type: "accept" },
		});
		await waitFor(() => promptedTexts(adapters[0]).length === 2);
		expect(promptedTexts(adapters[0])[1]).toContain("first result");
		runtime.subagents.reconcile(childId);
		expect(promptedTexts(adapters[0])).toHaveLength(2);
		await runtime.dispose();
	});

	test("a notified marker without its journal item still completes and delivers", async () => {
		const { harnesses, adapters } = fakeHarnessRegistry(SCRIPT);
		const runtime = createTestRuntime({ harnesses });
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		runtime.db
			.update(chatSubagentLinks)
			.set({ status: "idle", lastNotifiedTurnId: "t1" })
			.where(eq(chatSubagentLinks.childSessionId, childId))
			.run();

		prompt(runtime, childId, "go");
		await waitFor(() => promptedTexts(adapters[0]).length === 1);
		const completed = parentItems(runtime, parentId, "item-1").filter(
			(item) => item.status === "completed",
		);
		expect(completed).toHaveLength(1);
		expect(completed[0]?.rawOutput).toMatchObject({
			childTurnId: "t1",
			result: "first result",
		});

		runtime.db
			.update(chatSubagentLinks)
			.set({ status: "running", lastNotifiedTurnId: null })
			.where(eq(chatSubagentLinks.childSessionId, childId))
			.run();
		runtime.subagents.reconcile(childId);
		expect(
			parentItems(runtime, parentId, "item-1").filter(
				(item) => item.status === "completed",
			),
		).toHaveLength(1);
		expect(runtime.subagents.get(childId)).toMatchObject({
			status: "idle",
			lastNotifiedTurnId: "t1",
		});
		expect(promptedTexts(adapters[0])).toHaveLength(1);
		await runtime.dispose();
	});

	test("a completion missed while the parent is down is delivered once after a restart", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "chat-subagents-"));
		const firstRegistry = fakeHarnessRegistry(SCRIPT);
		const first = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses: firstRegistry.harnesses,
		});
		const parentId = createSession(first);
		const childId = createSession(first);
		linkChild(first, parentId, childId);
		await first.live.dispose(parentId);
		prompt(first, childId, "go");
		await waitFor(() => first.subagents.get(childId)?.status === "idle");
		expect(promptedTexts(firstRegistry.adapters[0])).toHaveLength(0);
		expect(deliveryMessages(first, parentId, childId)).toHaveLength(0);
		await first.dispose();

		const secondRegistry = fakeHarnessRegistry(SCRIPT);
		const second = createChatRuntime({
			dataDir,
			openDatabase: createBunChatDb,
			harnesses: secondRegistry.harnesses,
		});
		second.commands.continueSession({
			sessionId: parentId,
			cwd: "/tmp/workspace",
			harnessSessionId: "fake-parent",
		});
		await waitFor(() => promptedTexts(secondRegistry.adapters[0]).length === 1);
		expect(promptedTexts(secondRegistry.adapters[0])[0]).toContain(
			"first result",
		);

		const epoch = second.sessions.get(childId)?.epoch ?? "";
		second.subagents.published({
			v: 1,
			sessionId: childId,
			cursor: { epoch, seq: 9999 },
			ts: Date.now(),
			event: {
				type: "turn",
				turn: turn("t1", { status: "completed", completedAtMs: 9 }),
			},
		});
		second.subagents.reconcile(childId);
		expect(second.subagents.deliverPendingForParent(parentId)).toBe(0);
		expect(promptedTexts(secondRegistry.adapters[0])).toHaveLength(1);
		expect(deliveryMessages(second, parentId, childId)).toHaveLength(1);
		await second.dispose();
	});

	test("a pending completion is not sent to a parent relaunched on another account", async () => {
		const { harnesses, adapters } = fakeHarnessRegistry(SCRIPT);
		const runtime = createTestRuntime({ harnesses });
		const parentId = runtime.commands.createSession({
			commandId: randomUUID(),
			scopeId: SCOPE,
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
			agentConfigId: "cfg-a",
		}).sessionId;
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		await runtime.live.dispose(parentId);
		prompt(runtime, childId, "go");
		await waitFor(() => runtime.subagents.get(childId)?.status === "idle");

		expect(() =>
			runtime.commands.continueSession({
				sessionId: parentId,
				cwd: "/tmp/workspace",
				harnessSessionId: "fake-parent",
				agentConfigId: "cfg-b",
			}),
		).toThrow(/different agent config/);
		expect(runtime.subagents.deliverPendingForParent(parentId)).toBe(0);
		expect(deliveryMessages(runtime, parentId, childId)).toHaveLength(0);

		runtime.commands.continueSession({
			sessionId: parentId,
			cwd: "/tmp/workspace",
			harnessSessionId: "fake-parent",
			agentConfigId: "cfg-a",
		});
		await waitFor(() => promptedTexts(adapters[2]).length === 1);
		expect(promptedTexts(adapters[2])[0]).toContain("first result");
		expect(deliveryMessages(runtime, parentId, childId)).toHaveLength(1);
		await runtime.dispose();
	});

	const NATIVE_SCRIPT: FakeHarnessScript = {
		start: [
			{
				kind: "session",
				session: { status: "idle", harnessSessionId: "native-1" },
			},
		],
		turns: SCRIPT.turns,
	};

	function replaceParent(runtime: ChatRuntime, parentId: string): string {
		return runtime.commands.createSession({
			commandId: randomUUID(),
			scopeId: SCOPE,
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
			modelId: "m2",
			resume: { harnessSessionId: "native-1", replacesSessionId: parentId },
		}).sessionId;
	}

	test("a late child completion follows the parent to its successor", async () => {
		const { harnesses, adapters } = registryByOrder([
			NATIVE_SCRIPT,
			SCRIPT,
			NATIVE_SCRIPT,
			NATIVE_SCRIPT,
		]);
		const runtime = createTestRuntime({ harnesses });
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		await waitFor(
			() => runtime.sessions.get(parentId)?.harnessSessionId === "native-1",
		);
		linkChild(runtime, parentId, childId);
		await runtime.live.dispose(parentId);

		const successorId = replaceParent(runtime, parentId);
		expect(successorId).not.toBe(parentId);
		await waitFor(
			() => runtime.subagents.get(childId)?.parentSessionId === successorId,
		);
		expect(runtime.subagents.get(childId)?.parentTurnId).toBe(
			"paradev-subagent-item-1",
		);
		expect(parentItems(runtime, successorId, "item-1")).toMatchObject([
			{ status: "running", linkedSessionId: childId },
		]);

		prompt(runtime, childId, "go");
		await waitFor(() => promptedTexts(adapters[2]).length === 1);
		expect(promptedTexts(adapters[2])[0]).toContain("first result");
		expect(promptedTexts(adapters[0])).toHaveLength(0);
		expect(
			parentItems(runtime, parentId, "item-1").filter(
				(item) => item.status === "completed",
			),
		).toHaveLength(0);
		expect(deliveryMessages(runtime, successorId, childId)).toHaveLength(1);
		expect(
			runtime.subagents.transferToSuccessor({
				predecessorSessionId: parentId,
				successorSessionId: successorId,
			}),
		).toEqual({ transferred: 0 });
		await runtime.dispose();
	});

	test("a pending completion is delivered to the successor, a delivered one is not resent", async () => {
		const { harnesses, adapters } = registryByOrder([
			NATIVE_SCRIPT,
			SCRIPT,
			NATIVE_SCRIPT,
			NATIVE_SCRIPT,
		]);
		const runtime = createTestRuntime({ harnesses });
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		await waitFor(
			() => runtime.sessions.get(parentId)?.harnessSessionId === "native-1",
		);
		linkChild(runtime, parentId, childId);
		prompt(runtime, childId, "go");
		await waitFor(() => promptedTexts(adapters[0]).length === 1);

		await runtime.live.dispose(parentId);
		prompt(runtime, childId, "again");
		await waitFor(
			() => runtime.subagents.get(childId)?.lastNotifiedTurnId === "t2",
		);

		const successorId = replaceParent(runtime, parentId);
		await waitFor(() => promptedTexts(adapters[2]).length === 1);
		expect(promptedTexts(adapters[2])[0]).toContain("second result");
		expect(promptedTexts(adapters[2])[0]).not.toContain("first result");
		expect(
			deliveryMessages(runtime, successorId, childId).map(
				(item) => item.clientId,
			),
		).toEqual([subagentDeliveryClientId(childId, "t2")]);
		runtime.subagents.reconcile(childId);
		expect(runtime.subagents.deliverPendingForParent(successorId)).toBe(0);
		expect(promptedTexts(adapters[2])).toHaveLength(1);
		await runtime.dispose();
	});

	test("transfer is rejected across workspaces and accounts", async () => {
		const { harnesses, adapters } = registryByOrder([
			NATIVE_SCRIPT,
			SCRIPT,
			NATIVE_SCRIPT,
			NATIVE_SCRIPT,
		]);
		const runtime = createTestRuntime({ harnesses });
		const parentId = runtime.commands.createSession({
			commandId: randomUUID(),
			scopeId: SCOPE,
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
			agentConfigId: "cfg-a",
		}).sessionId;
		const childId = createSession(runtime);
		await waitFor(
			() => runtime.sessions.get(parentId)?.harnessSessionId === "native-1",
		);
		linkChild(runtime, parentId, childId);

		const otherScopeId = runtime.commands.createSession({
			commandId: randomUUID(),
			scopeId: "workspace-2",
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
			resume: { harnessSessionId: "native-1" },
		}).sessionId;
		expect(
			runtime.subagents.transferToSuccessor({
				predecessorSessionId: parentId,
				successorSessionId: otherScopeId,
			}),
		).toEqual({ transferred: 0, rejected: "workspace-mismatch" });

		await runtime.live.dispose(parentId);
		expect(() =>
			runtime.commands.createSession({
				commandId: randomUUID(),
				scopeId: SCOPE,
				harness: FAKE_HARNESS,
				cwd: "/tmp/workspace",
				agentConfigId: "cfg-b",
				modelId: "m2",
				resume: { harnessSessionId: "native-1", replacesSessionId: parentId },
			}),
		).toThrow(/different agent config/);
		const otherAccountId = runtime.commands.createSession({
			commandId: randomUUID(),
			scopeId: SCOPE,
			harness: FAKE_HARNESS,
			cwd: "/tmp/workspace",
			agentConfigId: "cfg-b",
		}).sessionId;
		await waitFor(
			() =>
				runtime.sessions.get(otherAccountId)?.harnessSessionId === "native-1",
		);
		expect(
			runtime.subagents.transferToSuccessor({
				predecessorSessionId: parentId,
				successorSessionId: otherAccountId,
			}),
		).toEqual({ transferred: 0, rejected: "account-mismatch" });
		expect(runtime.subagents.get(childId)?.parentSessionId).toBe(parentId);
		expect(parentItems(runtime, otherAccountId, "item-1")).toHaveLength(0);
		expect(promptedTexts(adapters.at(-1))).toHaveLength(0);
		await runtime.dispose();
	});

	const GATED_CHILD: FakeHarnessScript = {
		turns: [
			[
				{ kind: "turn", turn: turn("t1") },
				{ kind: "item", item: approvalRequest("ap1"), turnId: "t1" },
				{
					kind: "item",
					item: agentMessage("a1", "first result"),
					turnId: "t1",
				},
				{
					kind: "turn",
					turn: turn("t1", { status: "completed", completedAtMs: 2 }),
				},
				{ kind: "session", session: { status: "idle" } },
			],
			[
				{ kind: "turn", turn: turn("t2") },
				{
					kind: "item",
					item: agentMessage("a2", "second result"),
					turnId: "t2",
				},
				{
					kind: "turn",
					turn: turn("t2", { status: "completed", completedAtMs: 4 }),
				},
				{ kind: "session", session: { status: "idle" } },
			],
		],
	};

	async function gatedChildRuntime() {
		const { harnesses, adapters } = registryByOrder([SCRIPT, GATED_CHILD]);
		const runtime = createTestRuntime({ harnesses });
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		linkChild(runtime, parentId, childId);
		prompt(runtime, childId, "go");
		await waitFor(() => runtime.live.get(childId)?.turn?.status === "running");
		prompt(runtime, childId, "again");
		await waitFor(
			() => runtime.live.get(childId)?.queueState.prompts.length === 1,
		);
		return { runtime, adapters, parentId, childId };
	}

	test("a deliberate parent close cancels the child turn and pauses its queue", async () => {
		const { runtime, adapters, parentId, childId } = await gatedChildRuntime();

		await runtime.commands.closeSession({
			sessionId: parentId,
			userClosed: true,
		});

		await waitFor(() => runtime.subagents.get(childId)?.status === "stopped");
		const child = runtime.live.get(childId);
		expect(child).not.toBeNull();
		expect(child?.queueState.paused).toBe(true);
		expect(child?.queueState.prompts.map((entry) => entry.content)).toEqual([
			[{ type: "text", text: "again" }],
		]);
		expect(promptedTexts(adapters[1])).toHaveLength(1);
		expect(runtime.sessions.get(childId)?.closedAt ?? 0).toBe(0);
		expect(journalEnvelopes(runtime, childId).length).toBeGreaterThan(0);

		runtime.commands.resumeQueue({
			commandId: randomUUID(),
			sessionId: childId,
		});
		await waitFor(() => promptedTexts(adapters[1]).length === 2);
		await waitFor(() => runtime.subagents.get(childId)?.status === "idle");
		await runtime.dispose();
	});

	test("a deliberate parent close pauses a prompt held for the child startup", async () => {
		const delayedStart: FakeHarnessScript = {
			start: [{ kind: "session", session: { status: "idle" }, delayMs: 50 }],
			turns: SCRIPT.turns,
		};
		const { harnesses, adapters } = registryByOrder([SCRIPT, delayedStart]);
		const runtime = createTestRuntime({ harnesses });
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		runtime.live
			.require(childId)
			.promptOnceStarted([[{ type: "text", text: "held launch" }]]);
		linkChild(runtime, parentId, childId);

		await runtime.commands.closeSession({
			sessionId: parentId,
			userClosed: true,
		});

		await waitFor(() => {
			const queue = runtime.live.get(childId)?.queueState;
			return queue?.paused === true && queue.prompts.length === 1;
		});
		expect(runtime.live.get(childId)?.queueState.prompts[0]?.content).toEqual([
			{ type: "text", text: "held launch" },
		]);
		expect(promptedTexts(adapters[1])).toHaveLength(0);

		runtime.commands.resumeQueue({
			commandId: randomUUID(),
			sessionId: childId,
		});
		await waitFor(() => promptedTexts(adapters[1]).length === 1);
		expect(promptedTexts(adapters[1])[0]).toContain("held launch");
		await waitFor(() => runtime.subagents.get(childId)?.status === "idle");
		await runtime.dispose();
	});

	test("a non-user parent close leaves the child running", async () => {
		const { runtime, adapters, parentId, childId } = await gatedChildRuntime();

		await runtime.commands.closeSession({ sessionId: parentId });

		expect(runtime.live.get(childId)?.turn?.status).toBe("running");
		expect(runtime.live.get(childId)?.queueState.paused).toBe(false);
		runtime.commands.respondToApproval({
			commandId: randomUUID(),
			sessionId: childId,
			approvalId: "ap1",
			decision: { type: "accept" },
		});
		await waitFor(() => promptedTexts(adapters[1]).length === 2);
		await waitFor(
			() => runtime.subagents.get(childId)?.lastNotifiedTurnId === "t2",
		);
		await runtime.dispose();
	});

	test("detach settles the parent item and leaves the child and its children alone", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		const grandchildId = createSession(runtime);
		const greatGrandchildId = createSession(runtime);
		linkChild(runtime, parentId, childId, { commandId: "cmd-detach" });
		runtime.subagents.link({
			childSessionId: grandchildId,
			parentSessionId: childId,
			parentItemId: "item-grandchild",
			parentTurnId: "child-turn-1",
			scopeId: SCOPE,
			agent: "fake-agent",
			title: "Grandchild",
			prompt: "Grandchild",
			depth: 2,
		});
		runtime.subagents.link({
			childSessionId: greatGrandchildId,
			parentSessionId: grandchildId,
			parentItemId: "item-great-grandchild",
			parentTurnId: "grandchild-turn-1",
			scopeId: SCOPE,
			agent: "fake-agent",
			title: "Great-grandchild",
			prompt: "Great-grandchild",
			depth: 3,
		});

		expect(
			runtime.subagents.detach({
				scopeId: SCOPE,
				parentSessionId: "not-the-parent",
				childSessionId: childId,
			}),
		).toBeNull();
		expect(runtime.subagents.get(childId)).not.toBeNull();

		const detached = runtime.subagents.detach({
			scopeId: SCOPE,
			parentSessionId: parentId,
			childSessionId: childId,
		});
		expect(detached?.childSessionId).toBe(childId);
		expect(runtime.subagents.get(childId)).toBeNull();
		expect(runtime.subagents.listForParent(SCOPE, parentId)).toEqual([]);
		expect(runtime.subagents.depthOf(childId)).toBe(0);
		expect(runtime.subagents.get(grandchildId)).toMatchObject({
			parentSessionId: childId,
			depth: 1,
		});
		expect(runtime.subagents.depthOf(grandchildId)).toBe(1);
		expect(runtime.subagents.depthOf(greatGrandchildId)).toBe(2);
		expect(runtime.subagents.listForParent(SCOPE, childId)).toHaveLength(1);

		const items = parentItems(runtime, parentId, "item-1");
		expect(items.at(-1)).toMatchObject({
			status: "completed",
			subagent: false,
			canSteer: false,
			canStop: false,
			linkedSessionId: childId,
			rawOutput: { childSessionId: childId, status: "running", detached: true },
		});
		expect(items.at(-1)?.subagentStatus).toBeUndefined();
		expect(items.at(-1)?.completedAtMs).toBeNumber();

		prompt(runtime, childId, "go");
		await waitFor(() =>
			journalEnvelopes(runtime, childId).some(
				(envelope) =>
					envelope.event.type === "turn" &&
					envelope.event.turn.status === "completed",
			),
		);
		expect(parentItems(runtime, parentId, "item-1")).toHaveLength(items.length);
		expect(deliveryMessages(runtime, parentId, childId)).toHaveLength(0);
		await runtime.dispose();
	});

	test("listSessions names the parent only for linked children, not reserved or detached ones", async () => {
		const runtime = newRuntime();
		const parentId = createSession(runtime);
		const childId = createSession(runtime);
		const reservedId = createSession(runtime);
		runtime.db
			.insert(chatSubagentCommands)
			.values({
				commandId: "cmd-reserved",
				kind: "create",
				digest: "digest",
				scopeId: SCOPE,
				parentSessionId: parentId,
				childSessionId: reservedId,
				parentItemId: "item-reserved",
				parentTurnId: "parent-turn-1",
				title: "Reserved",
				depth: 1,
				status: "reserved",
				resultJson: null,
				createdAt: 1,
				updatedAt: 1,
			})
			.run();
		linkChild(runtime, parentId, childId);

		const listed = runtime.commands.listSessions({ scopeId: SCOPE });
		const byId = new Map(listed.map((row) => [row.sessionId, row]));
		expect(byId.get(childId)).toMatchObject({
			parentSessionId: parentId,
			parentItemId: "item-1",
		});
		expect(byId.get(reservedId)?.parentSessionId).toBeNull();
		expect(byId.get(reservedId)?.parentItemId).toBeNull();
		expect(byId.get(parentId)?.parentSessionId).toBeNull();
		expect(byId.get(parentId)?.parentItemId).toBeNull();

		runtime.subagents.detach({
			scopeId: SCOPE,
			parentSessionId: parentId,
			childSessionId: childId,
		});
		const after = new Map(
			runtime.commands
				.listSessions({ scopeId: SCOPE })
				.map((row) => [row.sessionId, row]),
		);
		expect(after.get(childId)?.parentSessionId).toBeNull();
		expect(after.get(reservedId)?.parentSessionId).toBeNull();
		await runtime.dispose();
	});

	test("disposing the parent without closing it leaves the child running", async () => {
		const { runtime, adapters, parentId, childId } = await gatedChildRuntime();

		await runtime.live.dispose(parentId);

		expect(runtime.live.get(childId)?.turn?.status).toBe("running");
		expect(runtime.live.get(childId)?.queueState.paused).toBe(false);
		runtime.commands.respondToApproval({
			commandId: randomUUID(),
			sessionId: childId,
			approvalId: "ap1",
			decision: { type: "accept" },
		});
		await waitFor(() => promptedTexts(adapters[1]).length === 2);
		await runtime.dispose();
	});
});
