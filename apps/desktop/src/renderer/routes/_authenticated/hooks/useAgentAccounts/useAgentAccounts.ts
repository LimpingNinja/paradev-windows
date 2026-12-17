import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { useState } from "react";
import { useHostRouterAccounts } from "renderer/hooks/host-service/useHostAgentRouter";
import { useHostUsageQuota } from "renderer/hooks/host-service/useHostUsageQuota";
import { useChatProviders } from "renderer/hooks/useChatProviders";
import { dynamicCliQuotaProviders } from "renderer/utils/usage/cliQuotaProviders";
import {
	type AccountAgent,
	isManagedAgent,
	visibleQuotaAgents,
} from "renderer/routes/_authenticated/components/AgentAccounts/utils/visibleQuotaAgents";
import {
	dedupeLocalAccounts,
	inAccountOrder,
	listAgentAccounts,
} from "renderer/routes/_authenticated/utils/agentAccounts";

/** The agent accounts of one host: every screen that shows or picks an account reads them here. */
export function useAgentAccounts(hostUrl: string | null) {
	const chatProviders = useChatProviders(hostUrl);
	const cliProviders = dynamicCliQuotaProviders(chatProviders.providers);
	const quotaQuery = useHostUsageQuota(hostUrl, cliProviders);
	const routerQuery = useHostRouterAccounts(hostUrl);
	const [isRefreshing, setIsRefreshing] = useState(false);

	const routerAccounts = routerQuery.data?.accounts ?? [];
	const localAccounts = dedupeLocalAccounts(quotaQuery.data ?? []);
	const order = routerQuery.data?.accountOrder ?? [];
	const accountsFor = (agent: AccountAgent) =>
		listAgentAccounts({
			agent,
			routerAccounts,
			localAccounts: isManagedAgent(agent)
				? localAccounts.filter((account) => account.agent === agent)
				: [],
			localDefault:
				routerQuery.data?.localDefaultAgents?.includes(agent) ?? false,
			order,
		});
	const extraAgents = chatProviders.providers
		.filter((provider: ProviderDescriptor) =>
			provider.capabilities.includes("quota"),
		)
		.flatMap((provider: ProviderDescriptor) => [provider.id, provider.harness]);
	const accounts = visibleQuotaAgents(localAccounts, extraAgents).flatMap(
		(agent) =>
			isManagedAgent(agent)
				? accountsFor(agent)
				: localAccounts.filter((account) => account.agent === agent),
	);

	const orderedAccounts = inAccountOrder(
		(["claude", "codex", "agy"] as const).flatMap(accountsFor),
		order,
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
		orderedAccounts,
		accountsFor,
		refresh,
		isRefreshing,
	};
}
