import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { useState } from "react";
import { useHostRouterAccounts } from "renderer/hooks/host-service/useHostAgentRouter";
import { useHostUsageQuota } from "renderer/hooks/host-service/useHostUsageQuota";
import { useChatProviders } from "renderer/hooks/useChatProviders";
import { dynamicCliQuotaProviders } from "renderer/utils/usage/cliQuotaProviders";
import { dedupeUsageAccounts } from "../../utils/dedupeUsageAccounts";
import { mergeRouterAccounts } from "../../utils/routerUsageAccounts";
import {
	type AccountAgent,
	isManagedAgent,
	visibleQuotaAgents,
} from "../../utils/visibleQuotaAgents";

export function useAgentAccountRows(hostUrl: string | null) {
	const chatProviders = useChatProviders(hostUrl);
	const cliProviders = dynamicCliQuotaProviders(chatProviders.providers);
	const quotaQuery = useHostUsageQuota(hostUrl, cliProviders);
	const routerQuery = useHostRouterAccounts(hostUrl);
	const [isRefreshing, setIsRefreshing] = useState(false);

	const localAccounts = dedupeUsageAccounts(quotaQuery.data ?? []);
	const accountsFor = (agent: AccountAgent) =>
		mergeRouterAccounts(
			agent,
			routerQuery.data?.accounts ?? [],
			isManagedAgent(agent)
				? localAccounts.filter((account) => account.agent === agent)
				: [],
			routerQuery.data?.localDefaultAgents?.includes(agent) ?? false,
		);
	const extraAgents = chatProviders.providers
		.filter((provider: ProviderDescriptor) =>
			provider.capabilities.includes("quota"),
		)
		.flatMap((provider: ProviderDescriptor) => [provider.id, provider.harness]);
	const accounts = visibleQuotaAgents(localAccounts, extraAgents).flatMap(
		(agent) =>
			isManagedAgent(agent)
				? accountsFor(agent as AccountAgent)
				: localAccounts.filter((account) => account.agent === agent),
	);

	const refresh = () => {
		setIsRefreshing(true);
		// A failed refresh keeps the last good data; the next poll retries.
		void Promise.allSettled([
			quotaQuery.refresh(),
			routerQuery.invalidate(),
		]).finally(() => setIsRefreshing(false));
	};

	return {
		quotaQuery,
		routerQuery,
		chatProviders,
		localAccounts,
		accounts,
		accountsFor,
		refresh,
		isRefreshing,
	};
}
