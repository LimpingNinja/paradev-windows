import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { SubagentBackend } from "./client";
import { runSubagentsServe, SUBAGENT_TOOLS } from "./serve";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const PARENT_ID = "parent-session-1";
const OTHER_PARENT_ID = "other-parent-1";
const CHILD_ID = "child-session-1";
const SIBLING_ID = "sibling-session-1";
const SEND_COMMAND_ID = "33333333-3333-4333-8333-333333333333";

type FakeOptions = {
	children?: Array<Record<string, unknown>>;
	listError?: Error;
};

function fakeBackend(calls: Array<[string, unknown]>, opts: FakeOptions = {}) {
	const backend: SubagentBackend = {
		create: async (input) => {
			calls.push(["create", input]);
			return {
				childSessionId: CHILD_ID,
				parentSessionId: input.parentSessionId,
				parentItemId: "item-1",
			};
		},
		list: async (input) => {
			calls.push(["list", input]);
			if (opts.listError) throw opts.listError;
			if (opts.children) return opts.children as never;
			return [
				{
					childSessionId: CHILD_ID,
					parentSessionId: input.parentSessionId,
					parentItemId: "item-1",
					title: "Review diff",
					agent: "codex",
					status: "running",
				},
			];
		},
		send: async (input) => {
			calls.push(["send", input]);
			return { itemId: "item-2" };
		},
		stop: async (input) => {
			calls.push(["stop", input]);
			return { childSessionId: input.childSessionId, stopped: true };
		},
		read: async (input) => {
			calls.push(["read", input]);
			return { ok: true, envelopes: [] };
		},
	};
	return backend;
}

async function connectClient(
	calls: Array<[string, unknown]>,
	opts: FakeOptions = {},
) {
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	const serving = runSubagentsServe({
		scope: { workspaceId: WORKSPACE_ID, parentSessionId: PARENT_ID },
		backend: fakeBackend(calls, opts),
		transport: serverTransport,
	});
	const client = new Client({ name: "test-parent", version: "1.0.0" });
	await client.connect(clientTransport);
	return { client, serving };
}

describe("scoped subagents MCP server", () => {
	test("tool schemas expose no workspace or parent argument", () => {
		for (const tool of SUBAGENT_TOOLS) {
			const keys = Object.keys(tool.inputSchema.properties);
			expect(keys).not.toContain("workspaceId");
			expect(keys).not.toContain("parentSessionId");
			expect(keys).not.toContain("workspace");
			expect(keys).not.toContain("parent");
		}
		expect(SUBAGENT_TOOLS.map((tool) => tool.name)).toEqual([
			"subagents_create",
			"subagents_list",
			"subagents_send",
			"subagents_stop",
			"subagents_read",
		]);
	});

	test("every tool call is bound to the launch scope", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls);
		try {
			const listed = await client.listTools();
			expect(listed.tools.map((tool) => tool.name)).toEqual([
				"subagents_create",
				"subagents_list",
				"subagents_send",
				"subagents_stop",
				"subagents_read",
			]);

			const created = await client.callTool({
				name: "subagents_create",
				arguments: {
					agent: "codex",
					prompt: "Review the diff",
					commandId: "cmd-1",
				},
			});
			expect(created.isError).not.toBe(true);
			expect(created.structuredContent).toEqual({
				childSessionId: CHILD_ID,
				parentSessionId: PARENT_ID,
				parentItemId: "item-1",
			});

			await client.callTool({ name: "subagents_list", arguments: {} });
			await client.callTool({
				name: "subagents_send",
				arguments: { childSessionId: CHILD_ID, prompt: "Continue" },
			});
			await client.callTool({
				name: "subagents_stop",
				arguments: { childSessionId: CHILD_ID },
			});
			const read = await client.callTool({
				name: "subagents_read",
				arguments: { childSessionId: CHILD_ID },
			});
			expect(read.isError).not.toBe(true);
		} finally {
			await client.close();
		}
		await serving;
		const scope = { workspaceId: WORKSPACE_ID, parentSessionId: PARENT_ID };
		expect(calls).toEqual([
			[
				"create",
				{
					workspaceId: WORKSPACE_ID,
					parentSessionId: PARENT_ID,
					agent: "codex",
					prompt: "Review the diff",
					commandId: "cmd-1",
				},
			],
			["list", scope],
			["list", scope],
			[
				"send",
				{
					workspaceId: WORKSPACE_ID,
					childSessionId: CHILD_ID,
					prompt: "Continue",
				},
			],
			["list", scope],
			["stop", { workspaceId: WORKSPACE_ID, childSessionId: CHILD_ID }],
			["list", scope],
			["read", { workspaceId: WORKSPACE_ID, childSessionId: CHILD_ID }],
		]);
	});

	test("caller-supplied workspace and parent cannot redirect a call", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls);
		try {
			const created = await client.callTool({
				name: "subagents_create",
				arguments: {
					agent: "claude",
					prompt: "Hi",
					workspaceId: "00000000-0000-4000-8000-000000000099",
					parentSessionId: "other-parent",
					workspace: "00000000-0000-4000-8000-000000000099",
					parent: "other-parent",
				},
			});
			expect(created.isError).not.toBe(true);
			const sent = await client.callTool({
				name: "subagents_send",
				arguments: {
					childSessionId: CHILD_ID,
					prompt: "Continue",
					workspaceId: "00000000-0000-4000-8000-000000000099",
				},
			});
			expect(sent.isError).not.toBe(true);
		} finally {
			await client.close();
		}
		await serving;
		expect(calls).toEqual([
			[
				"create",
				{
					workspaceId: WORKSPACE_ID,
					parentSessionId: PARENT_ID,
					agent: "claude",
					prompt: "Hi",
				},
			],
			["list", { workspaceId: WORKSPACE_ID, parentSessionId: PARENT_ID }],
			[
				"send",
				{
					workspaceId: WORKSPACE_ID,
					childSessionId: CHILD_ID,
					prompt: "Continue",
				},
			],
		]);
	});

	test("a child of another parent in the same workspace is refused for send, read and stop", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls);
		try {
			for (const call of [
				{
					name: "subagents_send",
					arguments: { childSessionId: SIBLING_ID, prompt: "Continue" },
				},
				{ name: "subagents_read", arguments: { childSessionId: SIBLING_ID } },
				{ name: "subagents_stop", arguments: { childSessionId: SIBLING_ID } },
				{
					name: "subagents_read",
					arguments: { childSessionId: PARENT_ID },
				},
			]) {
				const result = await client.callTool(call);
				expect(result.isError).toBe(true);
				expect(JSON.stringify(result.content)).toContain(
					"is not a child of parent",
				);
			}
		} finally {
			await client.close();
		}
		await serving;
		const scope = { workspaceId: WORKSPACE_ID, parentSessionId: PARENT_ID };
		expect(calls).toEqual([
			["list", scope],
			["list", scope],
			["list", scope],
			["list", scope],
		]);
	});

	test("a listed child whose parent does not match the bound parent is refused", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls, {
			children: [
				{
					childSessionId: SIBLING_ID,
					parentSessionId: OTHER_PARENT_ID,
					parentItemId: "item-9",
					title: "Sibling work",
					agent: "codex",
					status: "running",
				},
			],
		});
		try {
			const result = await client.callTool({
				name: "subagents_send",
				arguments: { childSessionId: SIBLING_ID, prompt: "Continue" },
			});
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain(
				"is not a child of parent",
			);
		} finally {
			await client.close();
		}
		await serving;
		expect(calls.map(([path]) => path)).toEqual(["list"]);
	});

	test("when the child check cannot run, no action reaches the host", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls, {
			listError: new Error("host list failed"),
		});
		try {
			const result = await client.callTool({
				name: "subagents_stop",
				arguments: { childSessionId: CHILD_ID },
			});
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain("host list failed");
		} finally {
			await client.close();
		}
		await serving;
		expect(calls.map(([path]) => path)).toEqual(["list"]);
	});

	test("read forwards limit and cursor, and send forwards a UUID commandId, after the child check", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls);
		try {
			const read = await client.callTool({
				name: "subagents_read",
				arguments: {
					childSessionId: CHILD_ID,
					limit: 50,
					before: { epoch: "epoch-1", seq: 42 },
				},
			});
			expect(read.isError).not.toBe(true);
			const sent = await client.callTool({
				name: "subagents_send",
				arguments: {
					childSessionId: CHILD_ID,
					prompt: "Continue",
					commandId: SEND_COMMAND_ID,
				},
			});
			expect(sent.isError).not.toBe(true);
		} finally {
			await client.close();
		}
		await serving;
		const scope = { workspaceId: WORKSPACE_ID, parentSessionId: PARENT_ID };
		expect(calls).toEqual([
			["list", scope],
			[
				"read",
				{
					workspaceId: WORKSPACE_ID,
					childSessionId: CHILD_ID,
					limit: 50,
					before: { epoch: "epoch-1", seq: 42 },
				},
			],
			["list", scope],
			[
				"send",
				{
					workspaceId: WORKSPACE_ID,
					childSessionId: CHILD_ID,
					prompt: "Continue",
					commandId: SEND_COMMAND_ID,
				},
			],
		]);
	});

	test("bad limit, cursor and send commandId fail before any host call", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls);
		try {
			for (const call of [
				{
					name: "subagents_read",
					arguments: { childSessionId: CHILD_ID, limit: 0 },
				},
				{
					name: "subagents_read",
					arguments: { childSessionId: CHILD_ID, limit: 501 },
				},
				{
					name: "subagents_read",
					arguments: {
						childSessionId: CHILD_ID,
						before: { epoch: "", seq: -1 },
					},
				},
				{
					name: "subagents_send",
					arguments: {
						childSessionId: CHILD_ID,
						prompt: "Continue",
						commandId: "not-a-uuid",
					},
				},
				{
					name: "subagents_create",
					arguments: {
						agent: "claude",
						prompt: "Hi",
						title: "x".repeat(81),
					},
				},
			]) {
				const result = await client.callTool(call);
				expect(result.isError).toBe(true);
			}
		} finally {
			await client.close();
		}
		await serving;
		expect(calls).toEqual([]);
	});

	test("empty agent, prompt and child fail as tool errors without calling the host", async () => {
		const calls: Array<[string, unknown]> = [];
		const { client, serving } = await connectClient(calls);
		try {
			for (const call of [
				{ name: "subagents_create", arguments: { agent: " ", prompt: "Hi" } },
				{
					name: "subagents_create",
					arguments: { agent: "claude", prompt: " " },
				},
				{
					name: "subagents_send",
					arguments: { childSessionId: "", prompt: "Hi" },
				},
				{ name: "subagents_read", arguments: { childSessionId: " " } },
				{ name: "unknown_tool", arguments: {} },
			]) {
				const result = await client.callTool(call);
				expect(result.isError).toBe(true);
			}
		} finally {
			await client.close();
		}
		await serving;
		expect(calls).toEqual([]);
	});

	test("an invalid bound scope fails before serving", async () => {
		await expect(
			runSubagentsServe({
				scope: { workspaceId: "not-a-uuid", parentSessionId: PARENT_ID },
				backend: fakeBackend([]),
				transport: InMemoryTransport.createLinkedPair()[1],
			}),
		).rejects.toThrow(/Invalid --workspace/);
	});

	test("closes when the parent ends stdin", async () => {
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		stdout.resume();
		const serving = runSubagentsServe({
			scope: { workspaceId: WORKSPACE_ID, parentSessionId: PARENT_ID },
			backend: fakeBackend([]),
			transport: new StdioServerTransport(stdin, stdout),
			eofSource: stdin,
		});
		stdin.end();
		await serving;
	});
});
