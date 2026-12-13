import type { Readable } from "node:stream";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
	CallToolRequestSchema,
	type CallToolResult,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { CLIError } from "@superset/cli-framework";
import { desiredPluginMcpServers } from "@superset/shared/plugins";
import { type EnabledPlugin, readEnabledPlugins } from "./host";
import { connectPluginMcp, type PluginRef } from "./mcp-client";

const NOT_MANAGED_HINT =
	"Run: paradev plugins list  (check the plugin is installed and enabled)";

/** A plugin that cannot be reached must not hold its first tool call open. */
const UPSTREAM_CONNECT_TIMEOUT_MS = 30_000;

type Upstream = Awaited<ReturnType<typeof connectPluginMcp>>;

/**
 * The one plugin a managed server name may serve. The name is only ever a
 * key in the desired set agent-setup materializes from enabled installs —
 * never a URL or a path — and the plugin it reaches comes from that entry's
 * managed proxy URL alone, so an organization's same-named plugin
 * (`deploy-<org prefix>`) reaches its own marketplace, not another's.
 */
export function resolveManagedMcpServer(
	server: string,
	enabled: EnabledPlugin[] | null,
): PluginRef {
	if (!enabled) {
		throw new CLIError(
			"installed_plugins.json is unreadable, so no plugin server can be served.",
			NOT_MANAGED_HINT,
		);
	}
	const desired = desiredPluginMcpServers(enabled);
	const entry = Object.hasOwn(desired, server) ? desired[server] : undefined;
	let pathname: string | undefined;
	try {
		pathname =
			entry && "url" in entry ? new URL(entry.url).pathname : undefined;
	} catch {
		pathname = undefined;
	}
	const match = pathname
		? /^\/mcp\/plugins\/([^/]+)\/([^/]+)\/?$/.exec(pathname)
		: null;
	if (!match) {
		throw new CLIError(
			`"${server}" is not an active Paradev plugin MCP server.`,
			NOT_MANAGED_HINT,
		);
	}
	return {
		marketplace: decodeURIComponent(match[1] as string),
		plugin: decodeURIComponent(match[2] as string),
	};
}

async function closeUpstream(upstream: Upstream): Promise<void> {
	await upstream.transport.terminateSession().catch(() => {});
	await upstream.client.close().catch(() => {});
}

function connectUpstream(
	ref: PluginRef,
	auth: { bearer: string; organizationId: string | undefined },
	timeoutMs: number,
): Promise<Upstream> {
	const pending = connectPluginMcp(`${ref.plugin}@${ref.marketplace}`, auth);
	if (timeoutMs <= 0) return pending;
	let timedOut = false;
	// A connect that lands after its timeout has no caller left; close it
	// rather than leak the session.
	pending.then(
		(upstream) => {
			if (timedOut) void closeUpstream(upstream);
		},
		() => {},
	);
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			timedOut = true;
			reject(
				new Error(
					`Timed out connecting to the "${ref.plugin}" plugin after ${timeoutMs}ms.`,
				),
			);
		}, timeoutMs);
	});
	return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
}

export function createPluginProxyServer(
	connect: () => Promise<Client>,
	name: string,
): Server {
	const server = new Server(
		{ name, version: "1.0.0" },
		{ capabilities: { tools: {} } },
	);
	server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
		const client = await connect();
		return client.listTools(request.params, { signal: extra.signal });
	});
	server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
		const client = await connect();
		return (await client.callTool(request.params, undefined, {
			signal: extra.signal,
		})) as CallToolResult;
	});
	return server;
}

function waitForClose(
	server: Server,
	eofSource: Readable | undefined,
	signal: AbortSignal | undefined,
): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			eofSource?.off("end", done);
			eofSource?.off("close", done);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		server.onclose = done;
		if (eofSource?.readableEnded || eofSource?.destroyed || signal?.aborted) {
			done();
			return;
		}
		eofSource?.once("end", done);
		eofSource?.once("close", done);
		signal?.addEventListener("abort", done, { once: true });
	});
}

export async function runMcpServe(opts: {
	server: string;
	auth: { bearer: string; organizationId: string | undefined };
	transport?: Transport;
	eofSource?: Readable;
	signal?: AbortSignal;
	connectTimeoutMs?: number;
}): Promise<void> {
	// Eligibility is settled from the local ledger alone, before any network:
	// an ineligible name never reaches connectPluginMcp.
	const ref = resolveManagedMcpServer(opts.server, readEnabledPlugins());
	// The upstream connection is lazy and shared: initialize alone must not
	// make the host wait on one slow plugin, and concurrent first requests
	// share one connect. A failed connect is dropped so a later request can
	// retry instead of serving that failure for the life of the process.
	let upstream: Promise<Upstream> | undefined;
	const connect = (): Promise<Client> => {
		if (!upstream) {
			const pending = connectUpstream(
				ref,
				opts.auth,
				opts.connectTimeoutMs ?? UPSTREAM_CONNECT_TIMEOUT_MS,
			);
			upstream = pending;
			pending.catch(() => {
				if (upstream === pending) upstream = undefined;
			});
		}
		return upstream.then((connected) => connected.client);
	};
	const server = createPluginProxyServer(connect, ref.plugin);
	const transport = opts.transport ?? new StdioServerTransport();
	// The SDK's stdio transport never reports stdin EOF, so the host hanging
	// up would otherwise leave this process (and the upstream session) alive.
	const eofSource =
		opts.eofSource ?? (opts.transport ? undefined : process.stdin);
	try {
		await server.connect(transport);
		await waitForClose(server, eofSource, opts.signal);
	} finally {
		await server.close().catch(() => {});
		// Bounded by the connect timeout when a connect is still in flight.
		const connected = upstream
			? await upstream.catch(() => undefined)
			: undefined;
		if (connected) await closeUpstream(connected);
	}
}
