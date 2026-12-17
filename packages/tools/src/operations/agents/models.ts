import type {
	AgentModelCatalog,
	CatalogEffort,
	CatalogModel,
} from "@superset/shared/agent-models";
import { z } from "zod";
import { ToolError } from "../../errors";
import { defineOperation } from "../../operation";
import { hostIdInput } from "../shared-inputs";
import { agentWorkspaceInput } from "./inputs";

export const AGENT_MODELS_QUERY_MAX = 100;

export const AGENT_MODEL_GUIDANCE =
	"Filter by model ID or label. A reported catalog comes from the host. An unknown catalog contains bundled suggestions only, so treat its IDs as unverified. Each model carries its own efforts. Defaults apply across the catalog and may not form a valid pair. Discovery may start a provider process.";

export interface AgentModelEntry {
	id: string;
	label: string;
	efforts?: CatalogEffort[];
}

export interface AgentModelsResult {
	agent: string;
	surface: "chat";
	availability: AgentModelCatalog["availability"];
	models: AgentModelEntry[];
	defaultModel?: { id: string; label: string };
	defaultEffort?: { id: string; label: string };
	defaultEfforts?: CatalogEffort[];
	query?: string;
	totalModels?: number;
	matchedModels?: number;
}

export interface AgentModelsInput {
	workspaceId: string;
	agent: string;
	query?: string;
}

export type AgentModelsQuery = (input: {
	agent: string;
	surface: "chat";
	workspaceId: string;
}) => Promise<AgentModelCatalog>;

function toEffort(effort: CatalogEffort): CatalogEffort {
	return {
		id: effort.id,
		label: effort.label,
		...(effort.model ? { model: effort.model } : {}),
	};
}

function toEntry(model: CatalogModel): AgentModelEntry {
	return {
		id: model.id,
		label: model.label,
		...(model.efforts !== undefined
			? { efforts: model.efforts.map(toEffort) }
			: {}),
	};
}

function matchesQuery(model: CatalogModel, query: string): boolean {
	return `${model.id} ${model.label}`.toLowerCase().includes(query);
}

export function toAgentModelsResult(
	agent: string,
	catalog: AgentModelCatalog,
	query?: string,
): AgentModelsResult {
	const needle = query?.trim().toLowerCase() || undefined;
	const matched = needle
		? catalog.models.filter((model) => matchesQuery(model, needle))
		: catalog.models;
	return {
		agent,
		surface: "chat",
		availability: catalog.availability,
		models: matched.map(toEntry),
		...(catalog.defaultModel
			? {
					defaultModel: {
						id: catalog.defaultModel.id,
						label: catalog.defaultModel.label,
					},
				}
			: {}),
		...(catalog.defaultEffort
			? {
					defaultEffort: {
						id: catalog.defaultEffort.id,
						label: catalog.defaultEffort.label,
					},
				}
			: {}),
		...(catalog.defaultEfforts !== undefined
			? { defaultEfforts: catalog.defaultEfforts.map(toEffort) }
			: {}),
		...(needle
			? {
					query: query?.trim(),
					totalModels: catalog.models.length,
					matchedModels: matched.length,
				}
			: {}),
	};
}

export async function fetchAgentModels(
	query: AgentModelsQuery,
	input: AgentModelsInput,
): Promise<AgentModelsResult> {
	let catalog: AgentModelCatalog;
	try {
		catalog = await query({
			agent: input.agent,
			surface: "chat",
			workspaceId: input.workspaceId,
		});
	} catch (error) {
		if (
			error instanceof Error &&
			/No procedure found on path "?agents\.models/.test(error.message)
		) {
			throw new ToolError(
				"This host is too old for model lookup: update host-service",
				"Update host-service or the Paradev desktop app on that host, then retry",
			);
		}
		throw new ToolError(
			`Could not list models for agent ${input.agent}`,
			"Check the agent preset or config id and that the workspace is on this host",
		);
	}
	return toAgentModelsResult(input.agent, catalog, input.query);
}

export const agentsModels = defineOperation({
	name: "agents_models",
	cli: ["agents", "models"],
	title: "List agent models",
	description: `List chat models and effort IDs in a workspace. ${AGENT_MODEL_GUIDANCE}`,
	annotations: {
		readOnlyHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	input: z.object({
		hostId: hostIdInput,
		workspaceId: agentWorkspaceInput,
		agent: z
			.string()
			.trim()
			.min(1)
			.describe(
				"Agent preset id or HostAgentConfig instance UUID, as passed when launching.",
			),
		query: z
			.string()
			.trim()
			.min(1)
			.max(AGENT_MODELS_QUERY_MAX)
			.optional()
			.describe(
				"Case-insensitive substring filter over model id and label, for long lists.",
			),
	}),
	async run(input, ctx) {
		const host = await ctx.workspaceHost(input.workspaceId, input.hostId);
		return fetchAgentModels((query) => host.agents.models.query(query), {
			workspaceId: input.workspaceId,
			agent: input.agent,
			...(input.query ? { query: input.query } : {}),
		});
	},
	summary(output, input) {
		const count =
			output.matchedModels !== undefined
				? `${output.matchedModels} of ${output.totalModels} models`
				: `${output.models.length} models`;
		const source =
			output.availability === "reported"
				? "host-reported catalog"
				: "unverified bundled list, host reported no catalog";
		return `${count} for ${input.agent} (${source})`;
	},
});
