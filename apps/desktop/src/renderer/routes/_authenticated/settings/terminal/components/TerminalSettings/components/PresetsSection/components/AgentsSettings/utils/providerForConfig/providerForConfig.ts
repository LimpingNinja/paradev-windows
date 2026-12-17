import { chatStartModes } from "@superset/chat/core";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { legacyChatProviders } from "renderer/hooks/useChatProviders";
import { isCliQuotaAgent } from "renderer/utils/usage/cliQuotaProviders";
import { isRemovedTombstone } from "../../components/ProviderMarketplace/utils/providerActions";

export type ProviderSnapshotState = "unknown" | "legacy" | "loaded";

export type AgentDetailKind =
	| "ready"
	| "legacy"
	| "disabled"
	| "unavailable"
	| "incompatible"
	| "signed-out"
	| "staged"
	| "missing"
	| "terminal-only"
	| "custom"
	| "profile-only"
	| "unknown";

export interface ProviderConfigInput {
	presetId: string;
	command: string;
}

export interface ProviderMatch {
	provider: ProviderDescriptor | null;
	catalogProvider: ProviderDescriptor | null;
}

export interface AgentDetailResolution extends ProviderMatch {
	kind: AgentDetailKind;
	showDetails: boolean;
	showQuota: boolean;
	showModels: boolean;
	quotaAgent: string | null;
	quotaAliases: string[];
	probe: boolean;
}

export function resolveProviderForConfig(
	config: ProviderConfigInput,
	providers: readonly ProviderDescriptor[],
): ProviderMatch {
	return {
		provider:
			providers.find(
				(provider) =>
					provider.source !== "catalog" && provider.id === config.presetId,
			) ?? null,
		catalogProvider:
			providers.find(
				(provider) =>
					provider.source === "catalog" && provider.id === config.presetId,
			) ?? null,
	};
}

const NO_PANELS = {
	showDetails: false,
	showQuota: false,
	showModels: false,
	quotaAgent: null,
	quotaAliases: [] as string[],
	probe: false,
};

export function resolveAgentDetail(
	config: ProviderConfigInput,
	providers: readonly ProviderDescriptor[],
	snapshotState: ProviderSnapshotState,
	options: { hasBundledDefault: boolean; isCustom: boolean },
): AgentDetailResolution {
	let match = resolveProviderForConfig(config, providers);
	if (!match.provider && snapshotState !== "loaded") {
		const legacy = resolveProviderForConfig(config, legacyChatProviders());
		if (legacy.provider) match = { ...match, ...legacy };
	}
	const { provider, catalogProvider } = match;
	const staticQuota =
		isCliQuotaAgent(config.presetId) ||
		(provider ? isCliQuotaAgent(provider.id) : false);
	const removed =
		provider?.source === "installed" && isRemovedTombstone(provider);

	if (provider && !removed) {
		if (provider.state === "ready") {
			const quotaCap = provider.capabilities.includes("quota") || staticQuota;
			const modelsCap =
				provider.capabilities.includes("models") ||
				(provider.models?.length ?? 0) > 0 ||
				staticQuota;
			const modesCap =
				Boolean(provider.startModes) ||
				Boolean(chatStartModes(config.presetId)) ||
				Boolean(chatStartModes(provider.id));
			const showDetails =
				(provider.source === "installed" || staticQuota) &&
				(quotaCap || modelsCap || modesCap);
			return {
				...match,
				kind: "ready",
				showDetails,
				showQuota: showDetails && quotaCap,
				showModels: showDetails && modelsCap,
				quotaAgent: showDetails && quotaCap ? provider.id : null,
				quotaAliases: [provider.harness, config.presetId].filter(
					(alias, index, all) =>
						alias !== provider.id && all.indexOf(alias) === index,
				),
				probe: false,
			};
		}
		if (provider.state === "available") {
			return { ...match, kind: "staged", ...NO_PANELS };
		}
		return { ...match, kind: provider.state, ...NO_PANELS };
	}

	if (catalogProvider) {
		return { ...match, kind: "staged", ...NO_PANELS };
	}
	if (removed) {
		return { ...match, kind: "missing", ...NO_PANELS };
	}
	if (snapshotState === "legacy") {
		if (staticQuota) {
			return {
				...match,
				kind: "legacy",
				showDetails: true,
				showQuota: true,
				showModels: true,
				quotaAgent: config.presetId,
				quotaAliases: [],
				probe: false,
			};
		}
		return {
			...match,
			kind: options.isCustom
				? "custom"
				: options.hasBundledDefault
					? "legacy"
					: "profile-only",
			showDetails: true,
			showQuota: !options.isCustom,
			showModels: true,
			quotaAgent: options.isCustom ? null : config.presetId,
			quotaAliases: [],
			probe: true,
		};
	}
	if (options.isCustom) {
		return { ...match, kind: "custom", ...NO_PANELS };
	}
	if (snapshotState === "loaded") {
		return {
			...match,
			kind: options.hasBundledDefault ? "terminal-only" : "missing",
			...NO_PANELS,
		};
	}
	return { ...match, kind: "unknown", ...NO_PANELS };
}
