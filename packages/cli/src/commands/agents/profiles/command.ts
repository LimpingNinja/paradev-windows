import { boolean, string, table } from "@superset/cli-framework";
import {
	type AgentProfilesResult,
	agentsProfiles,
} from "@superset/tools/operations/agents/profiles";
import { command } from "../../../lib/command";
import { requireHostTarget } from "../../../lib/host-target";
import { createCliToolContext, runOperation } from "../../../lib/tool-context";

export function displayAgentProfiles(data: unknown): string {
	const result = (data ?? {}) as Partial<AgentProfilesResult>;
	const items = result.items ?? [];
	if (!items.length) return "No chat agent profiles on this host.";
	return table(
		items.map((item) => ({
			label: item.label,
			preset: item.presetId,
			default: item.isDefault ? "yes" : "",
			surfaces: item.surfaces.join(", "),
			modes: item.modes?.map((mode) => mode.id).join(", ") ?? "",
			id: item.agent,
		})),
		["label", "preset", "default", "surfaces", "modes", "id"],
		["LABEL", "PRESET", "DEFAULT", "SURFACES", "MODES", "ID"],
	);
}

export default command({
	description:
		"List chat-capable agent profiles on a host as redacted launch choices",
	options: {
		host: string().desc("Target host machineId (required unless --local)"),
		local: boolean().desc("Target this machine (required unless --host)"),
	},
	display: displayAgentProfiles,
	run: async ({ ctx, options }) => {
		const flags = {
			host: options.host ?? undefined,
			local: options.local ?? undefined,
		};
		const hostId = requireHostTarget(flags);
		return runOperation(
			agentsProfiles,
			{ hostId },
			createCliToolContext(ctx, flags),
		);
	},
});
