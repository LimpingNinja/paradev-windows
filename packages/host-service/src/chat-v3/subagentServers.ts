import { resolveAppHomeDir } from "@superset/agent-setup/paths";
import type {
	ChatMcpServer,
	HarnessFactoryOptions,
} from "@superset/chat-runtime";
import { publicEnvPair } from "@superset/shared/public-env";
import { pluginCliPath } from "./pluginMcpServers";

export const SUBAGENT_MCP_SERVER_NAME = "paradev-subagents";

const WORKSPACE_ID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSubagentWorkspaceId(value: string | undefined): boolean {
	return WORKSPACE_ID_PATTERN.test(value?.trim() ?? "");
}

export function isSubagentParentSessionId(
	value: string | undefined,
): boolean {
	const sessionId = value?.trim() ?? "";
	if (!sessionId || /\s/.test(sessionId)) return false;
	if (sessionId === "discovery") return false;
	if (sessionId.startsWith("discover-")) return false;
	if (sessionId.startsWith("model-discovery-")) return false;
	return true;
}

export function enabledSubagentServers(
	options: Pick<HarnessFactoryOptions, "sessionId" | "scopeId">,
	cli: string | null = pluginCliPath(),
	env: NodeJS.ProcessEnv = process.env,
): ChatMcpServer[] {
	if (!cli) return [];
	if (!isSubagentWorkspaceId(options.scopeId)) return [];
	if (!isSubagentParentSessionId(options.sessionId)) return [];
	if (env.SUPERSET_HOST_RUN_MODE === "sandbox") return [];
	const workspaceId = options.scopeId.trim();
	const parentSessionId = options.sessionId.trim();
	return [
		{
			name: SUBAGENT_MCP_SERVER_NAME,
			command: cli,
			args: [
				"subagents",
				"serve",
				"--workspace",
				workspaceId,
				"--parent",
				parentSessionId,
			],
			env: {
				...publicEnvPair("HOME_DIR", resolveAppHomeDir()),
				...publicEnvPair("WORKSPACE_ID", workspaceId),
				...(env.ORGANIZATION_ID
					? publicEnvPair("ORGANIZATION_ID", env.ORGANIZATION_ID)
					: {}),
			},
		},
	];
}

export function disabledSubagentServers(
	_options?: Pick<HarnessFactoryOptions, "sessionId" | "scopeId">,
	_cli?: string | null,
	_env?: NodeJS.ProcessEnv,
): ChatMcpServer[] {
	return [];
}

// This branch ships `subagents serve`, so the default helper is enabled.
// The combined branch keeps this helper for built-in and dynamic parents.
export const subagentServers = enabledSubagentServers;
