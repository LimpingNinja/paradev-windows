import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { ORGANIZATION_HEADER } from "@superset/shared/constants";
import { env } from "../../../lib/env";
import {
	resolveManagedMcpServer,
	runMcpServe,
} from "../../../lib/plugins/mcp-serve";
import { withTempSupersetHome } from "../../../lib/settings/test-helpers";
import serveCommand from "./command";

const ORG_A = "organization-aaaaaaaa-1111";
const ORG_B = "organization-bbbbbbbb-2222";

type SeenRequest = {
	path: string;
	method: string | null;
	authorization: string | null;
	org: string | null;
};

type Fixture = { seen: SeenRequest[]; gate?: Promise<void> };
let fixture: Fixture;
let proxy: ReturnType<typeof startProxy>;

function startProxy(state: Fixture) {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const body = await request
				.clone()
				.text()
				.catch(() => "");
			let method: string | null = null;
			try {
				method = (JSON.parse(body) as { method?: string }).method ?? null;
			} catch {}
			state.seen.push({
				path: new URL(request.url).pathname,
				method,
				authorization: request.headers.get("authorization"),
				org: request.headers.get(ORGANIZATION_HEADER),
			});
			if (state.gate) await state.gate;
			const transport = new WebStandardStreamableHTTPServerTransport({
				enableJsonResponse: true,
			});
			const server = new Server(
				{ name: "stub", version: "1.0.0" },
				{ capabilities: { tools: {} } },
			);
			server.setRequestHandler(ListToolsRequestSchema, async (req) => {
				const tool = (name: string) => ({
					name,
					description: `${name} tool`,
					inputSchema: {
						type: "object" as const,
						properties: { text: { type: "string" } },
					},
				});
				return req.params?.cursor === "page-2"
					? { tools: [tool("fail")] }
					: { tools: [tool("echo")], nextCursor: "page-2" };
			});
			server.setRequestHandler(CallToolRequestSchema, async (call) => {
				if (call.params.name === "fail") {
					return {
						content: [{ type: "text" as const, text: "boom" }],
						isError: true,
					};
				}
				const text = String(call.params.arguments?.text ?? "");
				return {
					content: [{ type: "text" as const, text }],
					structuredContent: { echoed: text },
				};
			});
			await server.connect(transport);
			return transport.handleRequest(request);
		},
	});
}

const home = withTempSupersetHome("superset-cli-mcp-serve-");
const originalApiUrl = env.SUPERSET_API_URL;

beforeEach(() => {
	fixture = { seen: [] };
	proxy = startProxy(fixture);
	env.SUPERSET_API_URL = `http://127.0.0.1:${proxy.port}`;
	const dir = join(home.dir, "plugins");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "installed_plugins.json"),
		JSON.stringify({
			version: 1,
			plugins: [
				{ name: "deploy", marketplace: ORG_A, version: "1.0.0", enabled: true },
				{ name: "deploy", marketplace: ORG_B, version: "1.0.0", enabled: true },
				{ name: "off", marketplace: ORG_A, version: "1.0.0", enabled: false },
				{
					name: "skills-only",
					marketplace: ORG_A,
					version: "1.0.0",
					enabled: true,
					tools: false,
				},
			],
		}),
	);
});
afterEach(async () => {
	env.SUPERSET_API_URL = originalApiUrl;
	await proxy.stop(true);
});

describe("resolveManagedMcpServer", () => {
	const enabled = [
		{ name: "deploy", marketplace: ORG_A },
		{ name: "deploy", marketplace: ORG_B },
		{ name: "linear", marketplace: "superset" },
	];

	test("a colliding organization name resolves from its managed URL", () => {
		expect(resolveManagedMcpServer("deploy-bbbbbbbb", enabled)).toEqual({
			plugin: "deploy",
			marketplace: ORG_B,
		});
		expect(resolveManagedMcpServer("linear", enabled)).toEqual({
			plugin: "linear",
			marketplace: "superset",
		});
	});

	test("anything that is not a managed server name is refused", () => {
		for (const name of [
			"deploy",
			"https://example.com/mcp/plugins/superset/linear",
			"../linear",
			"unknown",
			"",
		]) {
			expect(() => resolveManagedMcpServer(name, enabled)).toThrow(
				"is not an active Paradev plugin MCP server",
			);
		}
		expect(() => resolveManagedMcpServer("linear", null)).toThrow("unreadable");
	});
});

test("the command is hidden but public", () => {
	expect(serveCommand.hidden).toBe(true);
	expect(serveCommand.audience).toBe("public");
});

test("forwards paged tools and structured and error results", async () => {
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	const serving = runMcpServe({
		server: "deploy-bbbbbbbb",
		auth: { bearer: "test-key", organizationId: "org-active" },
		transport: serverTransport,
	});
	const client = new Client({ name: "test-host", version: "1.0.0" });
	await client.connect(clientTransport);
	try {
		// Initialize alone opens no upstream connection: a slow plugin must
		// not delay the host bringing up the other servers.
		expect(fixture.seen).toEqual([]);

		const [first, echoed] = await Promise.all([
			client.listTools(),
			client.callTool({ name: "echo", arguments: { text: "hello" } }),
		]);
		expect(first.tools.map((tool) => tool.name)).toEqual(["echo"]);
		expect(first.nextCursor).toBe("page-2");
		expect(echoed.structuredContent).toEqual({ echoed: "hello" });
		expect(echoed.content).toEqual([{ type: "text", text: "hello" }]);
		// Both first requests shared the one upstream connect.
		expect(
			fixture.seen.filter((req) => req.method === "initialize"),
		).toHaveLength(1);

		const second = await client.listTools({ cursor: first.nextCursor });
		expect(second.tools.map((tool) => tool.name)).toEqual(["fail"]);
		expect(second.nextCursor).toBeUndefined();

		const failed = await client.callTool({ name: "fail", arguments: {} });
		expect(failed.isError).toBe(true);
		expect(failed.content).toEqual([{ type: "text", text: "boom" }]);

		expect(
			fixture.seen.every(
				(req) =>
					req.path === `/mcp/plugins/${ORG_B}/deploy` &&
					req.authorization === "Bearer test-key" &&
					req.org === "org-active",
			),
		).toBe(true);
		expect(fixture.seen.length).toBeGreaterThan(0);
	} finally {
		await client.close();
	}
	await serving;
});

test("refuses a server that is disabled or has no tools", async () => {
	for (const server of ["off", "skills-only"]) {
		await expect(
			runMcpServe({
				server,
				auth: { bearer: "test-key", organizationId: undefined },
				transport: InMemoryTransport.createLinkedPair()[1],
			}),
		).rejects.toThrow("is not an active Paradev plugin MCP server");
	}
	expect(fixture.seen).toEqual([]);
});

test("a connect that overruns its bound fails that call and can retry", async () => {
	let release: () => void = () => {};
	fixture.gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	const serving = runMcpServe({
		server: "deploy-aaaaaaaa",
		auth: { bearer: "test-key", organizationId: undefined },
		transport: serverTransport,
		connectTimeoutMs: 20,
	});
	const client = new Client({ name: "test-host", version: "1.0.0" });
	await client.connect(clientTransport);
	try {
		await expect(client.listTools()).rejects.toThrow("Timed out connecting");
		fixture.gate = undefined;
		release();
		const first = await client.listTools();
		expect(first.tools.map((tool) => tool.name)).toEqual(["echo"]);
		expect(
			fixture.seen.every((req) => req.path === `/mcp/plugins/${ORG_A}/deploy`),
		).toBe(true);
	} finally {
		fixture.gate = undefined;
		release();
		await client.close();
	}
	await serving;
});

test("closes when the host ends stdin, without touching upstream", async () => {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	stdout.resume();
	const serving = runMcpServe({
		server: "deploy-aaaaaaaa",
		auth: { bearer: "test-key", organizationId: undefined },
		transport: new StdioServerTransport(stdin, stdout),
		eofSource: stdin,
	});
	stdin.end();
	await serving;
	expect(fixture.seen).toEqual([]);
});
