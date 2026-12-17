import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import packageJson from "../package.json" with { type: "json" };
import type { McpToolCallEmitter } from "./define-tool";
import { registerWorkspaceBoard } from "./resources/workspace-board";
import { registerTools } from "./tools/register";

export const MCP_SERVER_VERSION = packageJson.version;

export interface McpServerOptions {
	onToolCall?: McpToolCallEmitter;
}

export function createMcpServer(options?: McpServerOptions): McpServer {
	const server = new McpServer(
		{ name: "superset", version: packageJson.version },
		{
			capabilities: { tools: {}, resources: {} },
			instructions: [
				"For linked delegation, use the chat host's subagents_create directly in the current workspace when the target is known. Skip host, project and workspace discovery. If a required linked tool is missing, report that and do not substitute a separate session, terminal or workspace.",
				"Use this server's general tools to manage tasks, create branch or PR workspaces, launch independent agents, open terminals and schedule recurring automations for the authenticated user. IDs are host-scoped. For external routing, call hosts_list first, then projects_list or workspaces_list on the selected host.",
				"Tools annotated destructive can delete, overwrite or replace real user data, such as a whole trigger set or a prompt. Confirm with the user before calling them.",
				"Tools annotated open-world reach outside Paradev's own data. They call Linear or other connected providers, publish pages, or run commands and agents that can change files on the user's machines.",
			].join(" "),
		},
	);
	registerTools(server, { onToolCall: options?.onToolCall });
	registerWorkspaceBoard(server);
	return server;
}
