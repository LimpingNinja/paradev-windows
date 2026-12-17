import { string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { sessionWorkspaceOptions } from "../../../lib/sessions";
import {
	assertAgent,
	assertCreateCommandId,
	assertOptionalField,
	assertPrompt,
	assertTitle,
	backendFromHostClient,
	parseSubagentScope,
	SUBAGENT_COMMAND_ID_MAX,
	SUBAGENT_TITLE_MAX,
} from "../../../lib/subagents/client";
import { createCliToolContext } from "../../../lib/tool-context";

export default command({
	description:
		"Create a cross-provider subagent as a real chat session under a parent session",
	options: {
		...sessionWorkspaceOptions,
		parent: string()
			.required()
			.desc("Parent chat session ID the subagent belongs to"),
		agent: string()
			.required()
			.desc(
				"Chat-capable agent preset id (e.g. `claude`, `codex`) or HostAgentConfig instance UUID",
			),
		prompt: string().required().desc("Initial prompt for the subagent"),
		model: string().desc(
			"Model for this launch (agent-specific; omit to use the agent default)",
		),
		effort: string().desc(
			"Reasoning effort for this launch (agent-specific; omit to use the agent default)",
		),
		mode: string().desc(
			"Launch mode for this chat session (agent-specific; omit to use the agent default)",
		),
		title: string().desc(
			`Title for the child session (at most ${SUBAGENT_TITLE_MAX} characters)`,
		),
		commandId: string().desc(
			`Idempotency key of at most ${SUBAGENT_COMMAND_ID_MAX} characters; reuse the same value only to retry the same create`,
		),
	},
	run: async ({ ctx, options }) => {
		const scope = parseSubagentScope({
			workspaceId: options.workspace,
			parentSessionId: options.parent,
		});
		const agent = assertAgent(options.agent);
		const prompt = assertPrompt(options.prompt);
		const model = assertOptionalField("model", options.model ?? undefined);
		const effort = assertOptionalField("effort", options.effort ?? undefined);
		const mode = assertOptionalField("mode", options.mode ?? undefined);
		const title = assertTitle(options.title ?? undefined);
		const commandId = assertCreateCommandId(options.commandId ?? undefined);
		const tools = createCliToolContext(ctx, {
			host: options.host ?? undefined,
			local: options.local ?? undefined,
		});
		const { target } = await tools.workspaceTarget(scope.workspaceId);
		const backend = backendFromHostClient(target.client);
		const data = await backend.create({
			...scope,
			agent,
			prompt,
			...(model ? { model } : {}),
			...(effort ? { effort } : {}),
			...(mode ? { mode } : {}),
			...(title ? { title } : {}),
			...(commandId ? { commandId } : {}),
		});
		return {
			data,
			message: `Started subagent ${data.childSessionId} under parent ${data.parentSessionId} (item ${data.parentItemId})`,
		};
	},
});
