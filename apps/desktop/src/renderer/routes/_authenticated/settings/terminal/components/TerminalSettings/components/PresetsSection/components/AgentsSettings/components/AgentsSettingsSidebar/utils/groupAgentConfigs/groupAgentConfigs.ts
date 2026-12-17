import { chatHarnessForPreset, cliChatProviders } from "@superset/chat/core";
import { resolveAgentLaunchPresetId } from "@superset/shared/agent-models";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";

export type AgentSnapshotState = "unknown" | "legacy" | "loaded";
export type AgentConfigGroup = "chat" | "console";

export interface ClassifiableAgentConfig {
	presetId: string;
	command: string;
}

const LEGACY_CUSTOM_CHAT_AGENTS = new Set<string>([
	...cliChatProviders.map((provider) => provider.agent),
	"claude",
	"codex",
]);

function chatLaunchPresetId(config: ClassifiableAgentConfig): string {
	const launchPresetId = resolveAgentLaunchPresetId(
		config.presetId,
		config.command,
	);
	if (!config.presetId.startsWith("custom")) return launchPresetId;
	const [commandToken = ""] = config.command.trim().split(/\s+/);
	const executable = (commandToken.split(/[\\/]/).pop() ?? "")
		.toLowerCase()
		.replace(/\.exe$/, "");
	return LEGACY_CUSTOM_CHAT_AGENTS.has(executable)
		? executable
		: launchPresetId;
}

function explicitProvider(
	providers: readonly ProviderDescriptor[],
	presetId: string,
): ProviderDescriptor | undefined {
	return providers.find(
		(provider) => provider.source !== "catalog" && provider.id === presetId,
	);
}

function isReadyChatProvider(
	provider: ProviderDescriptor | undefined,
): boolean {
	return provider?.state === "ready" && provider.capabilities.includes("chat");
}

export function classifyAgentConfig(
	config: ClassifiableAgentConfig,
	providers: readonly ProviderDescriptor[],
	snapshotState: AgentSnapshotState,
): AgentConfigGroup | "unknown" {
	if (snapshotState === "unknown") return "unknown";
	const explicit = explicitProvider(providers, config.presetId);
	if (isReadyChatProvider(explicit)) return "chat";
	return chatHarnessForPreset(chatLaunchPresetId(config)) ? "chat" : "console";
}

export interface GroupedAgentConfigs<T extends ClassifiableAgentConfig> {
	known: boolean;
	chat: T[];
	console: T[];
}

export function groupAgentConfigs<T extends ClassifiableAgentConfig>(
	configs: readonly T[],
	providers: readonly ProviderDescriptor[],
	snapshotState: AgentSnapshotState,
): GroupedAgentConfigs<T> {
	if (snapshotState === "unknown") {
		return { known: false, chat: [], console: [] };
	}
	const chat: T[] = [];
	const consoleGroup: T[] = [];
	for (const config of configs) {
		if (classifyAgentConfig(config, providers, snapshotState) === "chat") {
			chat.push(config);
		} else {
			consoleGroup.push(config);
		}
	}
	return { known: true, chat, console: consoleGroup };
}

export function reorderWithinGroup(
	orderedIds: readonly string[],
	groupIds: readonly string[],
	visibleIds: readonly string[],
	activeId: string,
	overId: string,
): string[] | null {
	if (activeId === overId) return null;
	const groupSet = new Set(groupIds);
	if (!groupSet.has(activeId) || !groupSet.has(overId)) return null;
	const visibleSet = new Set(visibleIds);
	const movableIds = orderedIds.filter((id) => visibleSet.has(id));
	const oldIndex = movableIds.indexOf(activeId);
	const newIndex = movableIds.indexOf(overId);
	if (oldIndex < 0 || newIndex < 0) return null;
	const reordered = [...movableIds];
	const [moved] = reordered.splice(oldIndex, 1);
	if (moved === undefined) return null;
	reordered.splice(newIndex, 0, moved);
	let nextIndex = 0;
	return orderedIds.map((id) => {
		if (!visibleSet.has(id)) return id;
		const next = reordered[nextIndex] ?? id;
		nextIndex += 1;
		return next;
	});
}
