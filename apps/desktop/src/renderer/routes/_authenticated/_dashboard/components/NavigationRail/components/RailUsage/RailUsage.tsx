import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useHostPdevUsage } from "renderer/hooks/host-service/useHostAgentRouter";
import {
	hostUsageQuotaQueryKey,
	providerUsageQuotaQueryKey,
} from "renderer/hooks/host-service/useHostUsageQuota";
import { useChatProviders } from "renderer/hooks/useChatProviders";
import { useIsAgentPresetEnabled } from "renderer/hooks/useIsAgentPresetEnabled";
import { useAgentAccountRows } from "renderer/routes/_authenticated/components/AgentAccounts/hooks/useAgentAccountRows";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider/LocalHostServiceProvider";
import { useSettings } from "renderer/stores/settings";
import { dynamicCliQuotaProviders } from "renderer/utils/usage/cliQuotaProviders";
import { pdevUsageAccount } from "renderer/utils/usage/pdevUsageAccount";
import { quotaAgentLabel } from "renderer/utils/usage/quotaAgentLabels";
import { RailUsageRing } from "./components/RailUsageRing";
import {
	hiddenQuotaAgents,
	withoutDisabledAccounts,
	withoutProvisionalCliAccounts,
} from "./utils/partitionRailAccounts";
import { selectRailUsage } from "./utils/selectRailUsage";

export function RailUsage() {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { activeHostUrl, activeOrganizationId } = useLocalHostService();
	const isShown = useSettings((s) => s.showRailUsage);
	const { accounts } = useAgentAccountRows(isShown ? activeHostUrl : null);
	const chatProviders = useChatProviders(isShown ? activeHostUrl : null);
	const showsPdev = useIsAgentPresetEnabled()("pdev");
	const pdev = useHostPdevUsage(isShown && showsPdev ? activeHostUrl : null);
	const revisionRef = useRef<string>("");
	useEffect(() => {
		if (!activeHostUrl || !chatProviders.revision) return;
		const scope = `${activeOrganizationId ?? ""}\n${activeHostUrl}\n`;
		const key = `${scope}${chatProviders.revision}`;
		const previous = revisionRef.current;
		revisionRef.current = key;
		if (!previous || previous === key) return;
		if (!previous.startsWith(scope)) return;
		void queryClient.invalidateQueries({
			queryKey: hostUsageQuotaQueryKey(activeHostUrl, activeOrganizationId),
		});
		void queryClient.invalidateQueries({
			queryKey: providerUsageQuotaQueryKey(
				activeHostUrl,
				activeOrganizationId,
			),
		});
	}, [activeHostUrl, activeOrganizationId, chatProviders.revision, queryClient]);
	if (!isShown) return null;
	const cliAgents = dynamicCliQuotaProviders(chatProviders.providers).map(
		(provider) => provider.agent,
	);
	const railAccounts = withoutProvisionalCliAccounts(
		accounts,
		chatProviders.hasSnapshot,
		cliAgents,
	);
	const visibleAccounts = withoutDisabledAccounts(
		railAccounts,
		hiddenQuotaAgents(
			chatProviders.providers,
			chatProviders.hasSnapshot,
			railAccounts,
			chatProviders.isLegacyHost,
		),
	);
	const agentOrder = chatProviders.providers
		.filter((provider: ProviderDescriptor) =>
			provider.capabilities.includes("quota"),
		)
		.flatMap((provider: ProviderDescriptor) => [provider.id, provider.harness]);
	const entries = selectRailUsage(
		visibleAccounts,
		showsPdev && pdev.data ? pdevUsageAccount(pdev.data) : null,
		agentOrder.length > 0 ? agentOrder : undefined,
	);

	return entries.map((entry) => (
		<RailUsageRing
			key={entry.account.accountKey}
			entry={entry}
			label={quotaAgentLabel(entry.account.agent, chatProviders.providers)}
			onOpen={() =>
				navigate({
					to: "/settings/usage",
					search:
						entry.account.agent === "pdev"
							? {}
							: {
									agent: entry.account.agent,
									accountKey: entry.account.accountKey,
								},
				})
			}
		/>
	));
}
