import type { AppRouter } from "@superset/host-service";
import type { BaseQuotaAgent } from "@superset/host-service/trpc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useCallback } from "react";
import { getHostServiceClientByUrl } from "renderer/lib/host-service-client";
import { CLI_QUOTA_PROVIDERS } from "renderer/utils/usage/cliQuotaProviders";
import {
	selectCliAccounts,
	selectDisplayUsageAccounts,
} from "renderer/utils/usage/selectQuotaAccounts";

type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RawUsageAccount = RouterOutputs["usage"]["quota"][number];
export type DisplayUsageAgent = BaseQuotaAgent;
export type UsageAccount = Omit<RawUsageAccount, "agent"> & {
	agent: DisplayUsageAgent;
};
export type CliUsageAccount = RawUsageAccount;
export type UsageQuotaWindow = RawUsageAccount["windows"][number];

export const HOST_USAGE_QUOTA_QUERY_KEY = ["host-usage-quota"] as const;
const USAGE_REFETCH_INTERVAL_MS = 5 * 60_000;
const USAGE_CACHE_MS = 24 * 60 * 60_000;

function quotaInput(forceRefresh?: boolean) {
	const legacyFlags = Object.fromEntries(
		CLI_QUOTA_PROVIDERS.flatMap((provider) =>
			provider.legacyFlag ? [[provider.legacyFlag, true]] : [],
		),
	);
	return {
		...(forceRefresh ? { forceRefresh: true } : {}),
		includeCliAgents: true,
		...legacyFlags,
	};
}

/**
 * Subscription quota for every AI CLI login on the given host. The host
 * caches upstream responses for ~5 min (faster polling gets the endpoint
 * 429-blacklisted), so the poll here mostly re-reads that cache; `refresh`
 * bypasses it for an explicit user-initiated update.
 */
function useQuota<T>(
	hostUrl: string | null,
	select: (accounts: RawUsageAccount[]) => T,
) {
	const queryClient = useQueryClient();
	const queryKey = [...HOST_USAGE_QUOTA_QUERY_KEY, hostUrl] as const;

	const query = useQuery({
		queryKey,
		enabled: !!hostUrl,
		queryFn: () => {
			if (!hostUrl) return [] as RawUsageAccount[];
			return getHostServiceClientByUrl(hostUrl).usage.quota.query(quotaInput());
		},
		select,
		refetchInterval: USAGE_REFETCH_INTERVAL_MS,
		staleTime: USAGE_REFETCH_INTERVAL_MS,
		// Keep the last accounts visible when returning after a long absence.
		gcTime: USAGE_CACHE_MS,
	});

	const refresh = useCallback(async () => {
		if (!hostUrl) return;
		const fresh = await getHostServiceClientByUrl(hostUrl).usage.quota.query(
			quotaInput(true),
		);
		queryClient.setQueryData(queryKey, fresh);
	}, [hostUrl, queryClient, queryKey]);

	return { ...query, refresh };
}

export function useHostUsageQuota(hostUrl: string | null) {
	return useQuota(hostUrl, selectDisplayUsageAccounts);
}

export function useCliQuota(hostUrl: string | null) {
	return useQuota(hostUrl, selectCliAccounts);
}
