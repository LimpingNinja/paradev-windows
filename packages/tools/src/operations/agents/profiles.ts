import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { z } from "zod";
import { ToolError } from "../../errors";
import { defineOperation } from "../../operation";

export const AGENT_PROFILE_NOTES_MAX = 300;

export const AGENT_PROFILE_GUIDANCE =
	"Returns redacted chat launch choices only: agent UUID, label, preset and modes. It never returns commands, arguments or environment, and never lists a terminal-only agent as chat. Pass the chosen agent UUID to create; a preset id alone resolves to the default row for that preset.";

export interface AgentProfileConfig {
	id: string;
	presetId: string;
	label: string;
	command: string;
	order: number;
}

export interface AgentProfileMode {
	id: string;
	label: string;
	permissionLevel?: string;
}

export interface AgentProfile {
	agent: string;
	label: string;
	presetId: string;
	isDefault: boolean;
	surfaces: ("chat" | "terminal")[];
	notes?: string;
	defaultModeId?: string;
	modes?: AgentProfileMode[];
}

export interface AgentProfilesResult {
	items: AgentProfile[];
}

export interface AgentProfilesQueries {
	configs: () => Promise<readonly AgentProfileConfig[]>;
	providers: () => Promise<{ providers: readonly ProviderDescriptor[] }>;
}

function readyChatProvider(
	providers: readonly ProviderDescriptor[],
	presetId: string,
): ProviderDescriptor | undefined {
	return providers.find(
		(provider) =>
			provider.id === presetId &&
			provider.state === "ready" &&
			provider.capabilities.includes("chat"),
	);
}

function chatProviderFor(
	config: AgentProfileConfig,
	providers: readonly ProviderDescriptor[],
): ProviderDescriptor | undefined {
	const explicit = readyChatProvider(providers, config.presetId);
	if (explicit || !config.presetId.startsWith("custom")) return explicit;

	const [commandToken = ""] = config.command.trim().split(/\s+/);
	const executable = (commandToken.split(/[\\/]/).pop() ?? "")
		.toLowerCase()
		.replace(/\.exe$/, "");
	if (executable !== "claude" && executable !== "codex") return undefined;
	const alias = readyChatProvider(providers, executable);
	return alias?.source === "builtin" ? alias : undefined;
}

function toNotes(provider: ProviderDescriptor): string | undefined {
	const notes = provider.description.trim();
	if (!notes) return undefined;
	return notes.length > AGENT_PROFILE_NOTES_MAX
		? notes.slice(0, AGENT_PROFILE_NOTES_MAX)
		: notes;
}

export function toAgentProfilesResult(
	configs: readonly AgentProfileConfig[],
	providers: readonly ProviderDescriptor[],
): AgentProfilesResult {
	const ordered = [...configs].sort((a, b) => a.order - b.order);
	const seenPresets = new Set<string>();
	const items: AgentProfile[] = [];
	for (const config of ordered) {
		const isDefault = !seenPresets.has(config.presetId);
		seenPresets.add(config.presetId);
		const provider = chatProviderFor(config, providers);
		if (!provider) continue;
		const notes = toNotes(provider);
		items.push({
			agent: config.id,
			label: config.label,
			presetId: config.presetId,
			isDefault,
			surfaces: provider.capabilities.includes("terminal")
				? ["chat", "terminal"]
				: ["chat"],
			...(notes ? { notes } : {}),
			...(provider.startModes
				? {
						defaultModeId: provider.startModes.defaultModeId,
						modes: provider.startModes.modes.map((mode) => ({
							id: mode.id,
							label: mode.label,
							...(mode.permissionLevel
								? { permissionLevel: mode.permissionLevel }
								: {}),
						})),
					}
				: {}),
		});
	}
	return { items };
}

export async function fetchAgentProfiles(
	queries: AgentProfilesQueries,
): Promise<AgentProfilesResult> {
	let configs: readonly AgentProfileConfig[];
	let providers: readonly ProviderDescriptor[];
	try {
		const [configRows, snapshot] = await Promise.all([
			queries.configs(),
			queries.providers(),
		]);
		configs = configRows;
		providers = snapshot.providers;
	} catch (error) {
		if (
			error instanceof Error &&
			/No procedure found on path "?(settings\.agentConfigs|providers)\./.test(
				error.message,
			)
		) {
			throw new ToolError(
				"This host is too old for profile lookup: update host-service",
				"Update host-service or the Paradev desktop app on that host, then retry",
			);
		}
		throw new ToolError(
			"Could not list agent profiles on this host",
			"Check that the host is running, then retry",
		);
	}
	return toAgentProfilesResult(configs, providers);
}

export const agentsProfiles = defineOperation({
	name: "agents_profiles",
	cli: ["agents", "profiles"],
	title: "List agent profiles",
	description: `List chat-capable agent configurations on a host as launch choices. ${AGENT_PROFILE_GUIDANCE} Use agents_list only when you need the full configured rows.`,
	annotations: {
		readOnlyHint: true,
		destructiveHint: false,
		openWorldHint: false,
	},
	input: z.object({
		hostId: z
			.string()
			.min(1)
			.describe(
				"Host machineId to query. See `hosts_list` to enumerate accessible hosts.",
			),
	}),
	async run(input, ctx) {
		const host = await ctx.host(input.hostId);
		return fetchAgentProfiles({
			configs: () => host.settings.agentConfigs.list.query(),
			providers: () => host.providers.list.query(),
		});
	},
	summary(output) {
		return `${output.items.length} chat agent profiles`;
	},
});
