import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type EnabledPlugin,
	mcpHeadersHelperCommand,
	readEnabledPlugins,
} from "@superset/agent-setup";
import { getBinDir, resolveAppHomeDir } from "@superset/agent-setup/paths";
import type { ChatMcpServer } from "@superset/chat-runtime";
import { desiredPluginMcpServers } from "@superset/shared/plugins";
import { publicEnvPair, readPublicEnv } from "@superset/shared/public-env";

export function pluginCliPath(
	execPath = process.execPath,
	platform = process.platform,
	exists: (file: string) => boolean = existsSync,
	hostEntry = process.argv[1],
) {
	const dir = dirname(execPath);
	const binary = platform === "win32" ? "superset.exe" : "superset";
	const resources =
		platform === "darwin"
			? join(dir, "..", "Resources")
			: join(dir, "resources");
	const desktop = join(resources, "resources", "bin", binary);
	if (exists(desktop)) return desktop;
	const standalone = join(dir, "..", "bin", binary);
	if (exists(standalone)) return standalone;
	if (hostEntry && /[\\/]host-service\.js$/.test(hostEntry)) {
		const dev = join(dirname(hostEntry), "..", "resources", "bin", binary);
		if (exists(dev)) return dev;
	}
	const shim = join(getBinDir(), binary);
	return exists(shim) ? shim : null;
}

export function chatPluginServers(
	enabled: EnabledPlugin[] | null,
	headersHelper: string | undefined,
	cli: string | null,
	env: Record<string, string>,
): ChatMcpServer[] {
	if (!enabled?.length) return [];
	const desired = desiredPluginMcpServers(enabled, { headersHelper });
	const servers: ChatMcpServer[] = [];
	for (const [name, server] of Object.entries(desired)) {
		if ("command" in server) {
			servers.push({
				name,
				command: server.command,
				args: [...(server.args ?? [])],
				env: server.env ?? {},
			});
		} else if (server.headersHelper) {
			// ACP and MSP have no headersHelper. Let the CLI authenticate the proxy connection.
			if (cli)
				servers.push({ name, command: cli, args: ["mcp", "serve", name], env });
			else
				console.warn(
					"[chat] Plugin MCP skipped because the bundled CLI is missing",
					name,
				);
		} else {
			servers.push({
				name,
				type: server.type,
				url: server.url,
				headers: server.headers ?? {},
			});
		}
	}
	return servers;
}

export function pluginMcpServers(): ChatMcpServer[] {
	const enabled = readEnabledPlugins();
	if (!enabled?.length) return [];
	const organization = process.env.ORGANIZATION_ID;
	const api = readPublicEnv("API_URL");
	return chatPluginServers(
		enabled,
		mcpHeadersHelperCommand(),
		pluginCliPath(),
		{
			...publicEnvPair("HOME_DIR", resolveAppHomeDir()),
			...(organization ? publicEnvPair("ORGANIZATION_ID", organization) : {}),
			...(api ? publicEnvPair("API_URL", api) : {}),
		},
	);
}
