import type { AppRouter } from "@superset/host-service";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useCallback } from "react";
import { getHostServiceClientByUrl } from "renderer/lib/host-service-client";
import {
	type CLI_QUOTA_LABELS,
	selectCliAccounts,
	selectDisplayUsageAccounts,
} from "renderer/utils/usage/selectQuotaAccounts";

type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RawUsageAccount = RouterOutputs["usage"]["quota"][number];
export type UsageAccount = Omit<RawUsageAccount, "agent"> & {
	agent: Exclude<RawUsageAccount["agent"], CliUsageAccount["agent"]>;
};
export type CliUsageAccount = Omit<RawUsageAccount, "agent"> & {
	agent: keyof typeof CLI_QUOTA_LABELS;
};
export type UsageQuotaWindow = RawUsageAccount["windows"][number];

export const HOST_USAGE_QUOTA_QUERY_KEY = ["host-usage-quota"] as const;
const USAGE_REFETCH_INTERVAL_MS = 5 * 60_000;
const USAGE_CACHE_MS = 24 * 60 * 60_000;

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
			return getHostServiceClientByUrl(hostUrl).usage.quota.query({
				includeMuse: true,
				includeDevin: true,
			});
		},
		select,
		refetchInterval: USAGE_REFETCH_INTERVAL_MS,
		staleTime: USAGE_REFETCH_INTERVAL_MS,
		gcTime: USAGE_CACHE_MS,
	});

	const refresh = useCallback(async () => {
		if (!hostUrl) return;
		const fresh = await getHostServiceClientByUrl(hostUrl).usage.quota.query({
			forceRefresh: true,
			includeMuse: true,
			includeDevin: true,
		});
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
