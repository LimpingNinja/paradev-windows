import { string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { sessionWorkspaceOptions } from "../../../lib/sessions";
import {
	assertPrompt,
	assertSendCommandId,
	assertSessionId,
	assertWorkspaceId,
	backendFromHostClient,
} from "../../../lib/subagents/client";
import { createCliToolContext } from "../../../lib/tool-context";

export default command({
	description: "Send a follow-up prompt to a subagent child session",
	options: {
		...sessionWorkspaceOptions,
		child: string().required().desc("Child session ID to send to"),
		prompt: string().required().desc("Prompt to send to the child session"),
		commandId: string().desc(
			"UUID for this prompt; omit it and the host makes one",
		),
	},
	run: async ({ ctx, options }) => {
		const workspaceId = assertWorkspaceId(options.workspace);
		const childSessionId = assertSessionId("--child", options.child);
		const prompt = assertPrompt(options.prompt);
		const commandId = assertSendCommandId(options.commandId ?? undefined);
		const tools = createCliToolContext(ctx, {
			host: options.host ?? undefined,
			local: options.local ?? undefined,
		});
		const { target } = await tools.workspaceTarget(workspaceId);
		const backend = backendFromHostClient(target.client);
		const data = await backend.send({
			workspaceId,
			childSessionId,
			prompt,
			...(commandId ? { commandId } : {}),
		});
		return { data, message: `Sent prompt to subagent ${childSessionId}` };
	},
});
