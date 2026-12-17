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
import { isManagedAgent } from "renderer/routes/_authenticated/components/AgentAccounts/utils/visibleQuotaAgents";
import { useAgentAccounts } from "renderer/routes/_authenticated/hooks/useAgentAccounts";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider/LocalHostServiceProvider";
import { useSettings } from "renderer/stores/settings";
import { dynamicCliQuotaProviders } from "renderer/utils/usage/cliQuotaProviders";
import { pdevUsageAccount } from "renderer/utils/usage/pdevUsageAccount";
import {
	QUOTA_AGENT_ORDER,
	quotaAgentLabel,
} from "renderer/utils/usage/quotaAgentLabels";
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
	const chatProviders = useChatProviders(isShown ? activeHostUrl : null);
	const preferences = useSettings((s) => s.railUsage);
	const { hiddenProviders } = preferences;
	const hasVisibleProvider =
		isShown &&
		(QUOTA_AGENT_ORDER.some((agent) => !hiddenProviders.includes(agent)) ||
			dynamicCliQuotaProviders(chatProviders.providers).length > 0);
	const { accounts } = useAgentAccounts(
		hasVisibleProvider ? activeHostUrl : null,
	);
	const showsPdev =
		useIsAgentPresetEnabled()("pdev") && !hiddenProviders.includes("pdev");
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
	const entries = selectRailUsage(
		visibleAccounts,
		showsPdev && pdev.data ? pdevUsageAccount(pdev.data) : null,
		preferences,
	);

	return entries.map((entry) => (
		<RailUsageRing
			key={`${entry.account.agent}:${entry.account.accountKey}`}
			entry={entry}
			label={quotaAgentLabel(entry.account.agent, chatProviders.providers)}
			onOpen={() => {
				const { agent, accountKey } = entry.account;
				if (agent === "pdev")
					return navigate({ to: "/settings/usage", search: {} });
				return isManagedAgent(agent)
					? navigate({ to: "/settings/agents", search: { accountKey } })
					: navigate({ to: "/settings/usage", search: { agent, accountKey } });
			}}
		/>
	));
}
