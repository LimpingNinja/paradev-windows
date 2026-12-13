import type {
	CliUsageAccount,
	RawUsageAccount,
	UsageAccount,
} from "renderer/hooks/host-service/useHostUsageQuota";
import {
	CLI_QUOTA_PROVIDERS,
	type CliQuotaProvider,
	isCliQuotaAgent,
} from "renderer/utils/usage/cliQuotaProviders";

export function selectDisplayUsageAccounts(
	accounts: readonly RawUsageAccount[],
	providers: readonly CliQuotaProvider[] = CLI_QUOTA_PROVIDERS,
): UsageAccount[] {
	return accounts.filter(
		(account) => !isCliQuotaAgent(account.agent, providers),
	) as UsageAccount[];
}

export function selectCliAccounts(
	accounts: readonly RawUsageAccount[],
	providers: readonly CliQuotaProvider[] = CLI_QUOTA_PROVIDERS,
): CliUsageAccount[] {
	return accounts.filter((account) =>
		isCliQuotaAgent(account.agent, providers),
	) as CliUsageAccount[];
}

export function mergeAuthoritativeUsageAccounts<
	T extends { agent: string; accountKey: string },
>(
	usage: readonly T[],
	provider: readonly T[] | null,
	providerAgents: readonly string[] = [],
): T[] {
	if (provider === null) return [...usage];
	const authoritativeAgents = new Set(providerAgents);
	const providerKeys = new Set(
		provider.map((account) => `${account.agent}\n${account.accountKey}`),
	);
	const kept = usage.filter(
		(account) =>
			!authoritativeAgents.has(account.agent) &&
			!providerKeys.has(`${account.agent}\n${account.accountKey}`),
	);
	return [...kept, ...provider];
}

export function mergeUsageAccounts<
	T extends { agent: string; accountKey: string },
>(legacy: readonly T[], provider: readonly T[]): T[] {
	const seen = new Set(
		legacy.map((account) => `${account.agent}\n${account.accountKey}`),
	);
	const merged = [...legacy];
	for (const account of provider) {
		const key = `${account.agent}\n${account.accountKey}`;
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(account);
	}
	return merged;
}
