import { string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { sessionWorkspaceOptions } from "../../../lib/sessions";
import {
	assertSessionId,
	assertWorkspaceId,
	backendFromHostClient,
} from "../../../lib/subagents/client";
import { createCliToolContext } from "../../../lib/tool-context";

export default command({
	description:
		"Stop a running subagent child session; its history stays readable",
	options: {
		...sessionWorkspaceOptions,
		child: string().required().desc("Child session ID to stop"),
	},
	run: async ({ ctx, options }) => {
		const workspaceId = assertWorkspaceId(options.workspace);
		const childSessionId = assertSessionId("--child", options.child);
		const tools = createCliToolContext(ctx, {
			host: options.host ?? undefined,
			local: options.local ?? undefined,
		});
		const { target } = await tools.workspaceTarget(workspaceId);
		const backend = backendFromHostClient(target.client);
		const data = await backend.stop({ workspaceId, childSessionId });
		return {
			data,
			message: data.stopped
				? `Stopped subagent ${childSessionId}`
				: `Subagent ${childSessionId} was not running, so nothing was stopped`,
		};
	},
});
