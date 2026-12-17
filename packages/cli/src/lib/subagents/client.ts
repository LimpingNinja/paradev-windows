import { CLIError } from "@superset/cli-framework";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	AGENT_MODELS_QUERY_MAX,
	type AgentModelsInput,
	type AgentModelsQuery,
	type AgentModelsResult,
	fetchAgentModels,
} from "@superset/tools/operations/agents/models";
import {
	type AgentProfileConfig,
	type AgentProfilesResult,
	fetchAgentProfiles,
} from "@superset/tools/operations/agents/profiles";

export type { AgentModelsResult, AgentProfilesResult };

export interface SubagentScope {
	workspaceId: string;
	parentSessionId: string;
}

export interface SubagentCreateInput extends SubagentScope {
	agent: string;
	prompt: string;
	model?: string;
	effort?: string;
	mode?: string;
	title?: string;
	commandId?: string;
}

export interface SubagentCreateResult {
	childSessionId: string;
	parentSessionId: string;
	parentItemId: string;
}

export interface SubagentListItem {
	childSessionId: string;
	parentSessionId: string;
	parentItemId: string;
	title: string;
	agent: string;
	status: string;
}

export interface SubagentCursor {
	epoch: string;
	seq: number;
}

export interface SubagentSendInput {
	workspaceId: string;
	childSessionId: string;
	prompt: string;
	commandId?: string;
}

export interface SubagentReadInput {
	workspaceId: string;
	childSessionId: string;
	limit?: number;
	before?: SubagentCursor;
}

export interface SubagentStopResult {
	childSessionId: string;
	stopped: boolean;
}

export type SubagentModelsInput = AgentModelsInput;

export interface SubagentBackend {
	create(input: SubagentCreateInput): Promise<SubagentCreateResult>;
	list(input: SubagentScope): Promise<SubagentListItem[]>;
	send(input: SubagentSendInput): Promise<unknown>;
	stop(input: {
		workspaceId: string;
		childSessionId: string;
	}): Promise<SubagentStopResult>;
	read(input: SubagentReadInput): Promise<unknown>;
	models?(input: SubagentModelsInput): Promise<AgentModelsResult>;
	profiles?(): Promise<AgentProfilesResult>;
}

export interface ScopedSubagentBackend {
	create(input: {
		agent: string;
		prompt: string;
		model?: string;
		effort?: string;
		mode?: string;
		title?: string;
		commandId?: string;
	}): Promise<SubagentCreateResult>;
	list(): Promise<SubagentListItem[]>;
	send(input: {
		childSessionId: string;
		prompt: string;
		commandId?: string;
	}): Promise<unknown>;
	stop(input: { childSessionId: string }): Promise<SubagentStopResult>;
	read(input: {
		childSessionId: string;
		limit?: number;
		before?: SubagentCursor;
	}): Promise<unknown>;
	models(input: { agent: string; query?: string }): Promise<AgentModelsResult>;
	profiles(): Promise<AgentProfilesResult>;
}

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertWorkspaceId(value: string | undefined): string {
	const trimmed = value?.trim() ?? "";
	if (!UUID_PATTERN.test(trimmed)) {
		throw new CLIError(
			"Invalid --workspace",
			"Pass the workspace UUID the parent session lives in",
		);
	}
	return trimmed;
}

export function assertSessionId(
	label: string,
	value: string | undefined,
): string {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		throw new CLIError(`Missing ${label}`, `Pass a non-empty ${label} value`);
	}
	return trimmed;
}

export function assertPrompt(value: string | undefined): string {
	if (!value?.trim()) {
		throw new CLIError(
			"Missing --prompt",
			"Pass a non-empty --prompt for the subagent",
		);
	}
	return value;
}

export function assertAgent(value: string | undefined): string {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		throw new CLIError(
			"Missing --agent",
			"Pass a chat-capable agent preset id or HostAgentConfig UUID",
		);
	}
	return trimmed;
}

export function parseSubagentScope(input: {
	workspaceId?: string;
	parentSessionId?: string;
}): SubagentScope {
	return {
		workspaceId: assertWorkspaceId(input.workspaceId),
		parentSessionId: assertSessionId("--parent", input.parentSessionId),
	};
}

export const SUBAGENT_TITLE_MAX = 80;
export const SUBAGENT_COMMAND_ID_MAX = 200;
export const SUBAGENT_READ_LIMIT_MAX = 500;

export function assertTitle(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	if (!value.trim() || value.length > SUBAGENT_TITLE_MAX) {
		throw new CLIError(
			"Invalid title",
			`Pass a title of at most ${SUBAGENT_TITLE_MAX} characters`,
		);
	}
	return value;
}

export function assertCreateCommandId(
	value: string | undefined,
): string | undefined {
	if (value === undefined) return undefined;
	if (!value.trim() || value.length > SUBAGENT_COMMAND_ID_MAX) {
		throw new CLIError(
			"Invalid commandId",
			`Pass a commandId of at most ${SUBAGENT_COMMAND_ID_MAX} characters`,
		);
	}
	return value;
}

export function assertSendCommandId(
	value: string | undefined,
): string | undefined {
	if (value === undefined) return undefined;
	if (!UUID_PATTERN.test(value.trim())) {
		throw new CLIError(
			"Invalid commandId",
			"Pass a UUID commandId, or omit it and the host makes one",
		);
	}
	return value.trim();
}

export function assertReadLimit(value: number | undefined): number | undefined {
	if (value === undefined) return undefined;
	if (
		!Number.isInteger(value) ||
		value < 1 ||
		value > SUBAGENT_READ_LIMIT_MAX
	) {
		throw new CLIError(
			"Invalid limit",
			`Pass a limit from 1 to ${SUBAGENT_READ_LIMIT_MAX}`,
		);
	}
	return value;
}

export function assertCursor(
	value: SubagentCursor | undefined,
): SubagentCursor | undefined {
	if (value === undefined) return undefined;
	if (
		!value ||
		typeof value.epoch !== "string" ||
		!value.epoch.trim() ||
		!Number.isInteger(value.seq) ||
		value.seq < 0
	) {
		throw new CLIError(
			"Invalid before cursor",
			'Pass the nextBefore value from a previous read, e.g. {"epoch":"EPOCH","seq":42}',
		);
	}
	return { epoch: value.epoch, seq: value.seq };
}

export function assertOptionalField(
	label: string,
	value: string | undefined,
): string | undefined {
	if (value === undefined) return undefined;
	if (!value.trim()) {
		throw new CLIError(
			`Invalid ${label}`,
			`Pass a non-empty ${label} or omit it`,
		);
	}
	return value;
}

export function assertModelsQuery(
	value: string | undefined,
): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > AGENT_MODELS_QUERY_MAX) {
		throw new CLIError(
			"Invalid query",
			`Pass a query of at most ${AGENT_MODELS_QUERY_MAX} characters, or omit it`,
		);
	}
	return trimmed;
}

export function assertChildOfParent(
	children: readonly SubagentListItem[],
	scope: SubagentScope,
	childSessionId: string,
): SubagentListItem {
	const found = children.find(
		(child) =>
			child.childSessionId === childSessionId &&
			child.parentSessionId === scope.parentSessionId,
	);
	if (!found) {
		throw new CLIError(
			`Subagent ${childSessionId} is not a child of parent ${scope.parentSessionId}`,
			"Use subagents_list to see the children of this parent session",
		);
	}
	return found;
}

type HostSubagentsClient = {
	agents: { models: { query: AgentModelsQuery } };
	settings: {
		agentConfigs: {
			list: { query: () => Promise<readonly AgentProfileConfig[]> };
		};
	};
	providers: {
		list: {
			query: () => Promise<{ providers: readonly ProviderDescriptor[] }>;
		};
	};
	subagents: {
		create: {
			mutate: (input: SubagentCreateInput) => Promise<SubagentCreateResult>;
		};
		list: { query: (input: SubagentScope) => Promise<SubagentListItem[]> };
		send: { mutate: (input: SubagentSendInput) => Promise<unknown> };
		stop: {
			mutate: (input: {
				workspaceId: string;
				childSessionId: string;
			}) => Promise<SubagentStopResult>;
		};
		read: { query: (input: SubagentReadInput) => Promise<unknown> };
	};
};

export async function callSubagents<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		if (
			error instanceof Error &&
			/No procedure found on path "?subagents\./.test(error.message)
		) {
			throw new CLIError(
				"This host is too old for `paradev subagents` — update host-service",
				"Update host-service or the Paradev desktop app on that host",
			);
		}
		throw error;
	}
}

export function backendFromHostClient(client: unknown): SubagentBackend {
	const host = client as HostSubagentsClient;
	return {
		create: (input) => callSubagents(() => host.subagents.create.mutate(input)),
		list: (input) => callSubagents(() => host.subagents.list.query(input)),
		send: (input) => callSubagents(() => host.subagents.send.mutate(input)),
		stop: (input) => callSubagents(() => host.subagents.stop.mutate(input)),
		read: (input) => callSubagents(() => host.subagents.read.query(input)),
		models: (input) =>
			fetchAgentModels((query) => host.agents.models.query(query), input),
		profiles: () =>
			fetchAgentProfiles({
				configs: () => host.settings.agentConfigs.list.query(),
				providers: () => host.providers.list.query(),
			}),
	};
}

export function createScopedBackend(
	backend: SubagentBackend,
	scope: SubagentScope,
): ScopedSubagentBackend {
	const bound = parseSubagentScope(scope);
	const requireChild = async (rawChildSessionId: string): Promise<string> => {
		const childSessionId = assertSessionId("childSessionId", rawChildSessionId);
		const children = await backend.list({ ...bound });
		assertChildOfParent(children, bound, childSessionId);
		return childSessionId;
	};
	return {
		create: (input) => {
			const model = assertOptionalField("model", input.model);
			const effort = assertOptionalField("effort", input.effort);
			const mode = assertOptionalField("mode", input.mode);
			const title = assertTitle(input.title);
			const commandId = assertCreateCommandId(input.commandId);
			return backend.create({
				workspaceId: bound.workspaceId,
				parentSessionId: bound.parentSessionId,
				agent: assertAgent(input.agent),
				prompt: assertPrompt(input.prompt),
				...(model ? { model } : {}),
				...(effort ? { effort } : {}),
				...(mode ? { mode } : {}),
				...(title ? { title } : {}),
				...(commandId ? { commandId } : {}),
			});
		},
		list: () => backend.list({ ...bound }),
		send: async (input) => {
			const prompt = assertPrompt(input.prompt);
			const commandId = assertSendCommandId(input.commandId);
			const childSessionId = await requireChild(input.childSessionId);
			return backend.send({
				workspaceId: bound.workspaceId,
				childSessionId,
				prompt,
				...(commandId ? { commandId } : {}),
			});
		},
		stop: async (input) => {
			const childSessionId = await requireChild(input.childSessionId);
			return backend.stop({
				workspaceId: bound.workspaceId,
				childSessionId,
			});
		},
		read: async (input) => {
			const limit = assertReadLimit(input.limit);
			const before = assertCursor(input.before);
			const childSessionId = await requireChild(input.childSessionId);
			return backend.read({
				workspaceId: bound.workspaceId,
				childSessionId,
				...(limit !== undefined ? { limit } : {}),
				...(before ? { before } : {}),
			});
		},
		models: async (input) => {
			const agent = assertAgent(input.agent);
			const query = assertModelsQuery(input.query);
			if (!backend.models) {
				throw new CLIError(
					"This host is too old for model lookup: update host-service",
					"Update host-service or the Paradev desktop app on that host, then retry",
				);
			}
			return backend.models({
				workspaceId: bound.workspaceId,
				agent,
				...(query ? { query } : {}),
			});
		},
		profiles: async () => {
			if (!backend.profiles) {
				throw new CLIError(
					"This host is too old for profile lookup: update host-service",
					"Update host-service or the Paradev desktop app on that host, then retry",
				);
			}
			return backend.profiles();
		},
	};
}
