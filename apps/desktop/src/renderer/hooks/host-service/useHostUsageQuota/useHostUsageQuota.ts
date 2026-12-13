import type { AppRouter } from "@superset/host-service";
import type { BaseQuotaAgent } from "@superset/host-service/trpc";
import { isMissingProcedureError } from "@superset/shared/missing-procedure-error";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useCallback, useContext, useEffect, useRef } from "react";
import { getHostServiceClientByUrl } from "renderer/lib/host-service-client";
import { LocalHostServiceContext } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider/LocalHostServiceProvider";
import {
	CLI_QUOTA_PROVIDERS,
	type CliQuotaProvider,
} from "renderer/utils/usage/cliQuotaProviders";
import { QUOTA_AGENT_LABELS } from "renderer/utils/usage/quotaAgentLabels";
import {
	mergeAuthoritativeUsageAccounts,
	selectCliAccounts,
	selectDisplayUsageAccounts,
} from "renderer/utils/usage/selectQuotaAccounts";

type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RawUsageAccount = RouterOutputs["usage"]["quota"][number];
export type ProviderUsageAccount = RouterOutputs["providers"]["quota"][number];
export type DisplayUsageAgent = BaseQuotaAgent;
export type UsageAccount = Omit<RawUsageAccount, "agent"> & {
	agent: string;
};
export type CliUsageAccount = Omit<RawUsageAccount, "agent"> & {
	agent: string;
};
export type UsageQuotaWindow = RawUsageAccount["windows"][number];

export const HOST_USAGE_QUOTA_QUERY_KEY = ["host-usage-quota"] as const;
export const PROVIDER_USAGE_QUOTA_QUERY_KEY = ["provider-usage-quota"] as const;

export function hostUsageQuotaQueryKey(
	hostUrl: string | null,
	organizationId?: string | null,
) {
	return organizationId
		? ([...HOST_USAGE_QUOTA_QUERY_KEY, hostUrl, organizationId] as const)
		: ([...HOST_USAGE_QUOTA_QUERY_KEY, hostUrl] as const);
}

export function providerUsageQuotaQueryKey(
	hostUrl: string | null,
	organizationId?: string | null,
) {
	return organizationId
		? ([...PROVIDER_USAGE_QUOTA_QUERY_KEY, hostUrl, organizationId] as const)
		: ([...PROVIDER_USAGE_QUOTA_QUERY_KEY, hostUrl] as const);
}

export interface LastQuotaHost {
	hostUrl: string;
	organizationId: string | null;
}

export function resolveEffectiveHostUrl(
	hostUrl: string | null,
	organizationId: string | null,
	last: LastQuotaHost | null,
): string | null {
	if (hostUrl) return hostUrl;
	if (!last || !organizationId) return null;
	return last.organizationId === organizationId ? last.hostUrl : null;
}
const USAGE_REFETCH_INTERVAL_MS = 5 * 60_000;
const USAGE_CACHE_MS = 24 * 60 * 60_000;

export const LEGACY_CLI_QUOTA_PROVIDERS: readonly CliQuotaProvider[] = [
	{
		agent: "muse",
		label: QUOTA_AGENT_LABELS.muse ?? "muse",
		legacyFlag: "includeMuse",
	},
	{
		agent: "devin",
		label: QUOTA_AGENT_LABELS.devin ?? "devin",
		legacyFlag: "includeDevin",
	},
];

export function effectiveQuotaProviders(
	providers: readonly CliQuotaProvider[],
	isLegacyProviderHost: boolean,
): CliQuotaProvider[] {
	if (!isLegacyProviderHost) return [...providers];
	const merged = [...providers];
	for (const provider of LEGACY_CLI_QUOTA_PROVIDERS)
		if (!merged.some((entry) => entry.agent === provider.agent))
			merged.push(provider);
	return merged;
}

export function quotaInput(
	providers: readonly CliQuotaProvider[],
	forceRefresh?: boolean,
) {
	const all = [
		...CLI_QUOTA_PROVIDERS,
		...LEGACY_CLI_QUOTA_PROVIDERS,
		...providers,
	];
	const legacyFlags = Object.fromEntries(
		all.flatMap((provider) =>
			provider.legacyFlag ? [[provider.legacyFlag, true]] : [],
		),
	);
	return {
		...(forceRefresh ? { forceRefresh: true } : {}),
		includeCliAgents: true,
		...legacyFlags,
	};
}

type ProviderQuotaClient = {
	providers?: {
		quota?: {
			query: (input?: {
				ids?: string[];
			}) => Promise<ProviderUsageAccount[]>;
		};
	};
};

export async function fetchProviderQuota(
	hostUrl: string,
	clientForTest?: ProviderQuotaClient,
): Promise<ProviderUsageAccount[] | null> {
	const client = (clientForTest ??
		getHostServiceClientByUrl(hostUrl)) as ProviderQuotaClient;
	if (!client.providers?.quota) return null;
	try {
		return await client.providers.quota.query({});
	} catch (error) {
		if (isMissingProcedureError(error)) return null;
		throw error;
	}
}

/**
 * Subscription quota for every AI CLI login on the given host. The host
 * caches upstream responses for ~5 min (faster polling gets the endpoint
 * 429-blacklisted), so the poll here mostly re-reads that cache; `refresh`
 * bypasses it for an explicit user-initiated update.
 */
function useQuota<T>(
	hostUrl: string | null,
	select: (
		accounts: Array<RawUsageAccount | ProviderUsageAccount>,
		effectiveProviders: readonly CliQuotaProvider[],
	) => T,
	providers: readonly CliQuotaProvider[] = CLI_QUOTA_PROVIDERS,
) {
	const queryClient = useQueryClient();
	const hostContext = useContext(LocalHostServiceContext);
	const organizationId = hostContext?.activeOrganizationId ?? null;
	const lastHostRef = useRef<LastQuotaHost | null>(null);
	useEffect(() => {
		if (hostUrl) lastHostRef.current = { hostUrl, organizationId };
	}, [hostUrl, organizationId]);
	const effectiveHostUrl = resolveEffectiveHostUrl(
		hostUrl,
		organizationId,
		lastHostRef.current,
	);
	const queryKey = hostUsageQuotaQueryKey(effectiveHostUrl, organizationId);
	const providerQueryKey = providerUsageQuotaQueryKey(
		effectiveHostUrl,
		organizationId,
	);

	const query = useQuery({
		queryKey,
		enabled: !!hostUrl,
		queryFn: () => {
			if (!hostUrl) return [] as RawUsageAccount[];
			return getHostServiceClientByUrl(hostUrl).usage.quota.query(
				quotaInput(providers),
			);
		},
		refetchInterval: hostUrl ? USAGE_REFETCH_INTERVAL_MS : false,
		staleTime: USAGE_REFETCH_INTERVAL_MS,
		gcTime: USAGE_CACHE_MS,
	});

	const providerQuery = useQuery({
		queryKey: providerQueryKey,
		enabled: !!hostUrl,
		queryFn: () =>
			hostUrl ? fetchProviderQuota(hostUrl) : Promise.resolve([]),
		refetchInterval: hostUrl ? USAGE_REFETCH_INTERVAL_MS : false,
		staleTime: USAGE_REFETCH_INTERVAL_MS,
		gcTime: USAGE_CACHE_MS,
		retry: false,
	});

	const baseAgents = new Set(
		CLI_QUOTA_PROVIDERS.map((provider) => provider.agent),
	);
	const providerAgents = providers
		.filter((provider) => !baseAgents.has(provider.agent))
		.map((provider) => provider.agent);
	const merged = mergeAuthoritativeUsageAccounts(
		query.data ?? [],
		(providerQuery.data ?? null) as Array<
			RawUsageAccount | ProviderUsageAccount
		> | null,
		providerAgents,
	);
	const effectiveProviders = effectiveQuotaProviders(
		providers,
		providerQuery.data === null,
	);
	const data =
		query.data === undefined && providerQuery.data === undefined
			? undefined
			: select(
					merged as Array<RawUsageAccount | ProviderUsageAccount>,
					effectiveProviders,
				);

	const refresh = useCallback(async () => {
		if (!hostUrl) return;
		const [fresh, providerFresh] = await Promise.allSettled([
			getHostServiceClientByUrl(hostUrl).usage.quota.query(
				quotaInput(providers, true),
			),
			fetchProviderQuota(hostUrl),
		]);
		if (fresh.status === "fulfilled")
			queryClient.setQueryData(queryKey, fresh.value);
		if (providerFresh.status === "fulfilled")
			queryClient.setQueryData(providerQueryKey, providerFresh.value);
	}, [hostUrl, providers, providerQueryKey, queryClient, queryKey]);

	return {
		...query,
		data,
		providerQuery,
		refresh,
		isLoading: query.isLoading || providerQuery.isLoading,
		isPending: query.isPending && providerQuery.isPending,
	};
}

export function useHostUsageQuota(
	hostUrl: string | null,
	providers?: readonly CliQuotaProvider[],
) {
	return useQuota(
		hostUrl,
		(accounts, effectiveProviders) =>
			selectDisplayUsageAccounts(
				accounts as RawUsageAccount[],
				effectiveProviders,
			) as UsageAccount[],
		providers,
	);
}

export function useCliQuota(
	hostUrl: string | null,
	providers?: readonly CliQuotaProvider[],
) {
	return useQuota(
		hostUrl,
		(accounts, effectiveProviders) =>
			selectCliAccounts(
				accounts as RawUsageAccount[],
				effectiveProviders,
			) as CliUsageAccount[],
		providers,
	);
}
