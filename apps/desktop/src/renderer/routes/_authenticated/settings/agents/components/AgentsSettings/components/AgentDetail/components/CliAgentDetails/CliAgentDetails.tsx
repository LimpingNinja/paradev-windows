import { chatStartModes } from "@superset/chat/core";
import type { CatalogModel } from "@superset/shared/agent-models";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { useEffect, useRef } from "react";
import { useAgentModelCatalog } from "renderer/hooks/useAgentModelCatalog";
import { LocalQuotaSection } from "renderer/routes/_authenticated/settings/usage/components/LocalQuotaSection";
import {
	CLI_QUOTA_PROVIDERS,
	type CliQuotaProvider,
	dynamicCliQuotaProviders,
} from "renderer/utils/usage/cliQuotaProviders";
import { CliModels } from "./components/CliModels";
import { CliPermissions } from "./components/CliPermissions";

function descriptorModels(
	provider: ProviderDescriptor | null | undefined,
): CatalogModel[] {
	return (provider?.models ?? []).map((model) => {
		const efforts = (provider?.efforts ?? [])
			.filter(
				(effort) => !effort.models?.length || effort.models.includes(model.id),
			)
			.map((effort) => ({ id: effort.id, label: effort.label }));
		return {
			id: model.id,
			label: model.label,
			...(efforts.length ? { efforts } : {}),
		};
	});
}

export function CliAgentDetails({
	hostUrl,
	agentId,
	presetId,
	command,
	provider,
	quotaAgent,
	quotaAliases,
	showQuota = true,
	showModels = true,
	probe = false,
}: {
	hostUrl: string | null;
	agentId: string;
	presetId: string;
	command?: string;
	provider?: ProviderDescriptor | null;
	quotaAgent?: string | null;
	quotaAliases?: readonly string[];
	showQuota?: boolean;
	showModels?: boolean;
	probe?: boolean;
}) {
	const modes =
		provider?.startModes ??
		chatStartModes(presetId) ??
		(provider ? chatStartModes(provider.id) : undefined);
	const catalog = useAgentModelCatalog(
		hostUrl,
		[{ id: agentId, presetId, command }],
		"chat",
	)[agentId];
	const load = useRef(catalog?.load);
	load.current = catalog?.load;
	const key = catalog?.key;
	useEffect(() => {
		if (key) load.current?.();
	}, [key]);
	const fallbackModels = descriptorModels(provider);
	const reported = catalog?.availability === "reported";
	const models = reported ? catalog.models : fallbackModels;
	const quotaProviders: readonly CliQuotaProvider[] | undefined = provider
		? dynamicCliQuotaProviders([provider])
		: quotaAgent
			? [...CLI_QUOTA_PROVIDERS, { agent: quotaAgent, label: quotaAgent }]
			: undefined;
	return (
		<>
			{showQuota ? (
				<LocalQuotaSection
					hostUrl={hostUrl}
					agent={quotaAgent ?? provider?.id ?? presetId}
					agentAliases={
						quotaAliases ??
						(provider ? [provider.harness, presetId] : undefined)
					}
					quotaProviders={quotaProviders}
				/>
			) : null}
			{showModels && (!probe || models.length > 0) ? (
				<CliModels
					models={models}
					defaultModelId={catalog?.defaultModel?.id}
					defaultEffort={catalog?.defaultEffort?.label}
					loading={
						!!hostUrl &&
						!probe &&
						!reported &&
						fallbackModels.length === 0 &&
						(!catalog?.settled || catalog.loading)
					}
					onRetry={hostUrl ? catalog?.load : undefined}
				/>
			) : null}
			{modes ? (
				<CliPermissions
					modes={modes.modes}
					defaultModeId={modes.defaultModeId}
				/>
			) : null}
		</>
	);
}
