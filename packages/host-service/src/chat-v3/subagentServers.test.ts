import { describe, expect, test } from "bun:test";
import { acpHarnessFactory } from "./acpHarnesses";
import {
	disabledSubagentServers,
	enabledSubagentServers,
	isSubagentParentSessionId,
	isSubagentWorkspaceId,
	SUBAGENT_MCP_SERVER_NAME,
	subagentServers,
} from "./subagentServers";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const CLI = "/bundled bin/superset";
const PARENT = "parent-session-1";

const base = { sessionId: PARENT, scopeId: WORKSPACE_ID };

describe("enabledSubagentServers", () => {
	test("returns the scoped serve server through the production CLI path", () => {
		const servers = enabledSubagentServers(base, CLI, {});
		expect(servers).toHaveLength(1);
		const server = servers[0];
		if (!server || !("command" in server)) throw new Error("expected stdio server");
		expect(server.name).toBe(SUBAGENT_MCP_SERVER_NAME);
		expect(server.command).toBe(CLI);
		expect(server.args).toEqual([
			"subagents",
			"serve",
			"--workspace",
			WORKSPACE_ID,
			"--parent",
			PARENT,
		]);
		expect(server.env.SUPERSET_WORKSPACE_ID).toBe(WORKSPACE_ID);
		expect(server.env.PARADEV_WORKSPACE_ID).toBe(WORKSPACE_ID);
		expect(server.env.SUPERSET_HOME_DIR).toBeTypeOf("string");
		expect(server.env.PARADEV_HOME_DIR).toBe(server.env.SUPERSET_HOME_DIR);
		expect(server.env.SUPERSET_ORGANIZATION_ID).toBeUndefined();
	});

	test("passes the organization through both env prefixes when set", () => {
		const servers = enabledSubagentServers(base, CLI, {
			ORGANIZATION_ID: "org-1",
		});
		const server = servers[0];
		if (!server || !("command" in server)) throw new Error("expected stdio server");
		expect(server.env.SUPERSET_ORGANIZATION_ID).toBe("org-1");
		expect(server.env.PARADEV_ORGANIZATION_ID).toBe("org-1");
	});

	test("the default helper is the enabled helper on this branch", () => {
		expect(subagentServers(base, CLI, {})).toEqual(
			enabledSubagentServers(base, CLI, {}),
		);
		expect(disabledSubagentServers(base, CLI, {})).toEqual([]);
	});

	test("trims the bound ids before putting them on the command line", () => {
		const servers = enabledSubagentServers(
			{ sessionId: `  ${PARENT}  `, scopeId: ` ${WORKSPACE_ID} ` },
			CLI,
			{},
		);
		const server = servers[0];
		if (!server || !("command" in server)) throw new Error("expected stdio server");
		expect(server.args).toContain(WORKSPACE_ID);
		expect(server.args).toContain(PARENT);
	});
});

describe("scope validation", () => {
	test.each([
		"",
		"w1",
		"workspace-1",
		"00000000-0000-4000-8000-00000000001",
		"00000000-0000-4000-8000-000000000001 extra",
	])("rejects workspace id %j", (scopeId) => {
		expect(isSubagentWorkspaceId(scopeId)).toBe(false);
		expect(
			enabledSubagentServers({ sessionId: PARENT, scopeId }, CLI, {}),
		).toEqual([]);
	});

	test("accepts a workspace UUID in any case", () => {
		expect(isSubagentWorkspaceId(WORKSPACE_ID.toUpperCase())).toBe(true);
	});

	test.each([
		"",
		"   ",
		"discovery",
		"discover-123",
		"model-discovery-models",
		"parent session",
	])("rejects parent session id %j", (sessionId) => {
		expect(isSubagentParentSessionId(sessionId)).toBe(false);
		expect(
			enabledSubagentServers({ sessionId, scopeId: WORKSPACE_ID }, CLI, {}),
		).toEqual([]);
	});

	test("gives no tools to discovery, sandbox or CLI-less parents", () => {
		expect(
			enabledSubagentServers(
				{ sessionId: "model-discovery-claude-acp", scopeId: WORKSPACE_ID },
				CLI,
				{},
			),
		).toEqual([]);
		expect(
			enabledSubagentServers(base, CLI, {
				SUPERSET_HOST_RUN_MODE: "sandbox",
			}),
		).toEqual([]);
		expect(enabledSubagentServers(base, null, {})).toEqual([]);
		expect(enabledSubagentServers(base, "", {})).toEqual([]);
	});
});

describe("ACP parent wiring", () => {
	test("a real ACP session exposes an MCP callback and discovery does not", () => {
		const resolveAttachment = async () => null;
		const factory = acpHarnessFactory(
			"claude-acp",
			{} as never,
			resolveAttachment,
		);
		if (!factory) throw new Error("expected claude-acp factory");
		const adapter = factory({
			sessionId: PARENT,
			scopeId: WORKSPACE_ID,
			harness: "claude-acp",
			cwd: "/tmp",
		}) as unknown as {
			options: { pluginMcpServers?: () => unknown[] };
		};
		expect(adapter.options.pluginMcpServers).toBeTypeOf("function");
		expect(Array.isArray(adapter.options.pluginMcpServers?.())).toBe(true);

		const discoveryFactory = acpHarnessFactory(
			"claude-acp",
			{} as never,
			resolveAttachment,
			undefined,
			{
				launch: async () => ({ command: "claude", env: {}, args: [] }),
				startupTimeoutMs: 1000,
			} as never,
		);
		if (!discoveryFactory) throw new Error("expected discovery factory");
		const discoveryAdapter = discoveryFactory({
			sessionId: "model-discovery-claude-acp",
			scopeId: WORKSPACE_ID,
			harness: "claude-acp",
			cwd: "/tmp",
		}) as unknown as {
			options: { pluginMcpServers?: () => unknown[] };
		};
		expect(discoveryAdapter.options.pluginMcpServers).toBeUndefined();
	});
});
