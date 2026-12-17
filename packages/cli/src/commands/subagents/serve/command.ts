import { boolean, string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { parseSubagentScope } from "../../../lib/subagents/client";
import { resolveServeBackend } from "../../../lib/subagents/localTarget";
import { runSubagentsServe } from "../../../lib/subagents/serve";

export default command({
	description:
		"Serve scoped subagent tools over stdio MCP for a bound parent session (launched by the host)",
	audience: "public",
	hidden: true,
	options: {
		workspace: string()
			.required()
			.desc("Workspace UUID the parent session lives in (set by the host)"),
		parent: string()
			.required()
			.desc("Parent chat session ID the subagents belong to (set by the host)"),
		host: string().desc(
			"Host the workspace lives on, or `cloud` (default: this machine's host when the workspace is on it, else the usual workspace resolution)",
		),
		local: boolean().desc("The workspace is on this machine"),
	},
	run: async ({ ctx, options, signal }) => {
		const scope = parseSubagentScope({
			workspaceId: options.workspace,
			parentSessionId: options.parent,
		});
		const backend = await resolveServeBackend(
			ctx,
			{
				host: options.host ?? undefined,
				local: options.local ?? undefined,
			},
			scope.workspaceId,
		);
		await runSubagentsServe({
			scope,
			backend,
			signal,
		});
		return undefined;
	},
});
