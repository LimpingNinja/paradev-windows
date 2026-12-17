import { string, table } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { sessionWorkspaceOptions } from "../../../lib/sessions";
import {
	backendFromHostClient,
	parseSubagentScope,
} from "../../../lib/subagents/client";
import { createCliToolContext } from "../../../lib/tool-context";

export default command({
	description: "List the subagents of a parent chat session",
	options: {
		...sessionWorkspaceOptions,
		parent: string()
			.required()
			.desc("Parent chat session ID whose subagents to list"),
	},
	display: (data) =>
		table(
			(data ?? []) as unknown as Record<string, unknown>[],
			["childSessionId", "parentItemId", "title", "agent", "status"],
			["CHILD", "ITEM", "TITLE", "AGENT", "STATUS"],
		),
	run: async ({ ctx, options }) => {
		const scope = parseSubagentScope({
			workspaceId: options.workspace,
			parentSessionId: options.parent,
		});
		const tools = createCliToolContext(ctx, {
			host: options.host ?? undefined,
			local: options.local ?? undefined,
		});
		const { target } = await tools.workspaceTarget(scope.workspaceId);
		const backend = backendFromHostClient(target.client);
		const data = await backend.list(scope);
		return {
			data,
			message: `${data.length} subagent(s) under parent ${scope.parentSessionId}`,
		};
	},
});
