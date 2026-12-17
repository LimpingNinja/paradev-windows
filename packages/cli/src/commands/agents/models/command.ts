import { boolean, string, table } from "@superset/cli-framework";
import {
	type AgentModelsResult,
	agentsModels,
} from "@superset/tools/operations/agents/models";
import { command } from "../../../lib/command";
import { createCliToolContext, runOperation } from "../../../lib/tool-context";

export function displayAgentModels(data: unknown): string {
	const result = (data ?? {}) as Partial<AgentModelsResult>;
	const lines = [
		result.availability === "reported"
			? "Availability: reported (the host reports a catalog for this agent)"
			: "Availability: unknown (unverified bundled list; the host reported no catalog)",
		result.defaultModel
			? `Default model: ${result.defaultModel.id} (${result.defaultModel.label})`
			: "Default model: not reported",
		result.defaultEffort
			? `Default effort: ${result.defaultEffort.id} (${result.defaultEffort.label})`
			: "Default effort: not reported",
	];
	if (result.defaultEfforts !== undefined) {
		lines.push(
			result.defaultEfforts.length
				? `Efforts for the default model: ${result.defaultEfforts
						.map((effort) => effort.id)
						.join(", ")}`
				: "Efforts for the default model: none reported",
		);
	}
	if (result.query !== undefined) {
		lines.push(
			`Matched ${result.matchedModels ?? 0} of ${result.totalModels ?? 0} models for "${result.query}"`,
		);
	}
	const models = result.models ?? [];
	lines.push(
		models.length
			? table(
					models.map((model) => ({
						id: model.id,
						label: model.label,
						efforts:
							model.efforts === undefined
								? ""
								: model.efforts.map((effort) => effort.id).join(", "),
					})),
					["id", "label", "efforts"],
					["MODEL", "LABEL", "EFFORTS"],
				)
			: "No models listed.",
	);
	return lines.join("\n");
}

export default command({
	description:
		"List model and effort ids from the catalog the host reports for a chat agent in a workspace",
	options: {
		workspace: string().required().desc("Workspace ID"),
		host: string().desc(
			"Host the workspace lives on, or `cloud` (default: the cloud if your account has cloud workspaces, else this machine)",
		),
		local: boolean().desc("The workspace is on this machine"),
		agent: string()
			.required()
			.desc("Agent preset id or HostAgentConfig instance UUID"),
		query: string().desc(
			"Case-insensitive substring filter over model id and label",
		),
	},
	display: displayAgentModels,
	run: async ({ ctx, options }) => {
		const tools = createCliToolContext(ctx, {
			host: options.host ?? undefined,
			local: options.local ?? undefined,
		});
		return runOperation(
			agentsModels,
			{
				workspaceId: options.workspace,
				agent: options.agent,
				query: options.query ?? undefined,
			},
			tools,
		);
	},
});
