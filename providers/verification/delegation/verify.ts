import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	indexLinkedSubagents,
	isParadevSubagentCall,
	linkedPresetId,
} from "../../../apps/desktop/src/renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/hooks/usePaneRegistry/components/ChatSession/utils/linkedSubagents";
import { resolveAppHomeDir } from "../../../packages/agent-setup/src/paths";
import { isKnownItem } from "../../../packages/chat/src/protocol";
import { subagentDeliveryClientId } from "../../../packages/chat-runtime/src";
import { journalEnvelopes } from "../../../packages/chat-runtime/src/testing/testUtils/testUtils";
import type { ChatMcpServer } from "../../sdk/src";
import { openHost } from "./host";
import { connect } from "./mcp";

const home = process.cwd();
assert.equal(dirname(home), import.meta.dir);
assert.equal(resolveAppHomeDir(), home);
mkdirSync(join(home, "bin"));
const shim = join(
	home,
	"bin",
	process.platform === "win32" ? "superset.exe" : "superset",
);
writeFileSync(shim, "");
const host = openHost(home);
const { chat, caller, workspaceId, until } = host;
function items(id: string) {
	return journalEnvelopes(chat, id).flatMap(({ event }) =>
		event.type === "item" ? [event.item] : [],
	);
}
function inputs() {
	return readFileSync(join(host.worktreePath, "inputs.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
}
try {
	const parent = await host.install("parent");
	const child = await host.install("child");
	await host.installExample();
	const { sessionId: parentSessionId } = await caller.sessions.create({
		workspaceId,
		agent: parent,
		prompt: `delegate ${child}`,
		mode: "ask",
	});
	const live = chat.live.require(parentSessionId);
	await until(parentSessionId, () => live.state.status === "awaiting_input");
	assert.equal(live.agentConfigId, parent);
	assert.equal(live.state.modeId, "ask");
	const approval = items(parentSessionId).find(
		(i) => i.kind === "approval_request",
	);
	assert.ok(approval && approval.status === "pending");
	const tool = items(parentSessionId).find((i) => i.id === "delegate");
	assert.ok(tool?.kind === "tool_call");
	assert.equal(tool.toolName, "subagents_create");
	const { servers, args } = tool.rawInput as {
		servers: ChatMcpServer[];
		args: { agent: string; prompt: string; title: string; commandId: string };
	};
	assert.equal(servers.length, 1);
	const [server] = servers;
	assert.ok(server && "command" in server);
	assert.equal(server.name, "paradev-subagents");
	assert.equal(server.command, shim);
	assert.deepEqual(server.args, [
		"subagents",
		"serve",
		"--workspace",
		workspaceId,
		"--parent",
		parentSessionId,
	]);
	assert.equal(server.env.SUPERSET_HOME_DIR, home);
	assert.equal(args.agent, child);
	console.log("PASS installed workers and parent MCP binding");
	const mcp = await connect(caller.subagents, {
		workspaceId: server.args[3],
		parentSessionId: server.args[5],
	});
	const { call } = mcp;
	try {
		await assert.rejects(
			call(tool.toolName, { ...args, mode: "full-access" }),
			/more auto-approval/,
		);
		const example = { agent: "example.studio", prompt: "example" };
		await assert.rejects(
			call(tool.toolName, { ...example, mode: "turbo" }),
			/Unsupported launch mode/,
		);
		await assert.rejects(
			call(tool.toolName, { ...example, mode: "full-access" }),
			/Unsupported launch mode/,
		);
		assert.deepEqual(await call("subagents_list"), { items: [] });
		console.log(
			"PASS MCP handshake, tools, mode ceiling and rejection of unsupported Example Studio modes",
		);
		const link = await call(tool.toolName, args);
		assert.deepEqual(await call(tool.toolName, args), link);
		const { childSessionId, parentItemId } = link;
		assert.equal(link.parentSessionId, parentSessionId);
		assert.notEqual(childSessionId, parentSessionId);
		assert.ok(parentItemId);
		await until(
			childSessionId,
			() => chat.subagents.get(childSessionId)?.status === "idle",
		);
		const target = { childSessionId };
		const childLive = chat.live.require(childSessionId);
		assert.equal(childLive.agentConfigId, child);
		assert.equal(childLive.state.modeId, "ask");
		assert.equal(chat.sessions.get(childSessionId)?.harness, "fixture-child");
		assert.equal(chat.sessions.get(childSessionId)?.agentConfigId, child);
		assert.equal(chat.sessions.get(parentSessionId)?.harness, "fixture-parent");
		assert.equal(chat.sessions.get(parentSessionId)?.agentConfigId, parent);
		const listing = await call("subagents_list");
		assert.equal(listing.items.length, 1);
		const row = indexLinkedSubagents(listing.items).get(parentItemId);
		assert.ok(row);
		assert.equal(row.childSessionId, childSessionId);
		assert.equal(row.agentConfigId, child);
		assert.equal(linkedPresetId(row), "fixture.child");
		assert.equal(row.status, "idle");
		await assert.rejects(
			call("subagents_read", { childSessionId: parentSessionId }),
			/not a child/,
		);

		const parentPage = await caller.sessions.read({
			workspaceId,
			sessionId: parentSessionId,
		});
		assert.ok(parentPage.ok);
		const updates = parentPage.envelopes.flatMap(({ event }) =>
			event.type === "item" && event.item.id === parentItemId ? [event] : [],
		);
		assert.deepEqual(
			updates.map(({ item }) => item.status),
			["running", "completed"],
		);
		for (const { item, turnId } of updates) {
			assert.ok(
				isKnownItem(item) &&
					item.kind === "tool_call" &&
					isParadevSubagentCall(item),
			);
			assert.equal(turnId, "parent-1");
			assert.equal(item.linkedSessionId, childSessionId);
			assert.equal(item.subagent, true);
			assert.equal(item.canSteer, true);
			assert.equal(item.canStop, true);
			assert.deepEqual(item.rawInput, {
				agent: child,
				prompt: args.prompt,
				childSessionId,
				parentAgentConfigId: parent,
			});
		}
		console.log(
			"PASS cross-provider link, desktop lookup, secondary profiles and scope",
		);

		function reconcile() {
			chat.subagents.reconcile(childSessionId);
			assert.equal(chat.subagents.deliverPendingForParent(parentSessionId), 0);
		}
		reconcile();
		assert.equal(live.state.status, "awaiting_input");
		assert.deepEqual(
			live.queueState.prompts.map((p) => p.clientId),
			[subagentDeliveryClientId(childSessionId, "child-1")],
		);
		assert.deepEqual(inputs(), [
			{
				profile: "parent",
				text: `delegate ${child}`,
				mode: "ask",
				servers: ["paradev-subagents"],
			},
			{ profile: "child", text: "first", mode: "ask", servers: [] },
		]);
		chat.commands.respondToApproval({
			sessionId: parentSessionId,
			commandId: crypto.randomUUID(),
			approvalId: approval.id,
			decision: { type: "accept" },
		});
		const parentDone = (n: number) =>
			until(
				parentSessionId,
				() =>
					live.turn?.id === `parent-${n}` && live.turn?.status === "completed",
			);
		await parentDone(2);
		assert.equal(live.queueState.prompts.length, 0);
		assert.equal(
			items(parentSessionId)
				.filter((i) => i.kind === "approval_request")
				.at(-1)?.status,
			"answered",
		);
		reconcile();
		console.log(
			"PASS completion queued through parent approval, then received",
		);

		const idle = await call("subagents_stop", target);
		assert.equal(idle.outcome, "already_idle");
		const send = {
			...target,
			prompt: "second",
			commandId: crypto.randomUUID(),
		};
		const sent = await call("subagents_send", send);
		assert.equal(sent.deduped, false);
		assert.deepEqual(await call("subagents_send", send), {
			...sent,
			deduped: true,
		});
		await parentDone(3);
		reconcile();
		await call("subagents_send", { ...target, prompt: "hold" });
		await until(
			childSessionId,
			() =>
				childLive.turn?.id === "child-3" && childLive.turn.status === "running",
		);
		const queued = await call("subagents_send", {
			...target,
			prompt: "stay queued",
		});
		assert.equal(queued.queued, true);
		const stop = await call("subagents_stop", target);
		assert.equal(stop.stopped, true);
		assert.equal(stop.outcome, "paused_queue");
		assert.equal(stop.queuedCount, 1);
		assert.equal(stop.queuePaused, true);
		await parentDone(4);
		reconcile();
		assert.equal((await call("subagents_list")).items[0].status, "stopped");
		const history = await call("subagents_read", target);
		assert.equal(history.ok, true);
		assert.deepEqual(
			history.envelopes.flatMap(
				({ event }: (typeof parentPage.envelopes)[number]) =>
					event.type === "item" && event.item.kind === "agent_message"
						? [event.item.text]
						: [],
			),
			["received first", "received second"],
		);
		assert.deepEqual(
			items(parentSessionId)
				.filter((i) => i.id === parentItemId)
				.map((i) => i.subagentStatus),
			["running", "idle", "running", "idle", "running", "stopped"],
		);
		const messages = items(parentSessionId).filter(
			(i) => i.kind === "user_message",
		);
		const messagesById = new Map(messages.map((item) => [item.id, item]));
		assert.deepEqual(
			[...messagesById.values()].slice(1).map((item) => item.clientId),
			["child-1", "child-2", "child-3"].map((id) =>
				subagentDeliveryClientId(childSessionId, id),
			),
		);
		assert.equal(live.queueState.prompts.length, 0);
		await chat.live.dispose(childSessionId);
		await chat.live.dispose(parentSessionId);
		const records = inputs();
		assert.deepEqual(
			records.filter((i) => i.profile === "child").map((i) => i.text),
			["first", "second", "hold"],
		);
		const deliveries = records.filter((i) => i.profile === "parent").slice(1);
		assert.equal(deliveries.length, 3);
		for (const [index, expected] of [
			"received first",
			"received second",
			null,
		].entries()) {
			const text = deliveries[index].text;
			assert.ok(text.includes(childSessionId));
			if (expected) assert.ok(text.endsWith(`Result:\n${expected}`));
			else assert.match(text, /status stopped/);
		}
		assert.equal(records.length, 7);
		console.log(
			"PASS send replay, stop, paused queue, read and exactly one parent input per child turn",
		);
	} finally {
		await mcp.close();
	}
} finally {
	await host.close();
}
