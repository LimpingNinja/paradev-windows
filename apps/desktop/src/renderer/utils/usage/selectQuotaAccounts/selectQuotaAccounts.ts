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
		(account): account is UsageAccount =>
			!isCliQuotaAgent(account.agent, providers),
	);
}

export function selectCliAccounts(
	accounts: readonly RawUsageAccount[],
	providers: readonly CliQuotaProvider[] = CLI_QUOTA_PROVIDERS,
): CliUsageAccount[] {
	return accounts.filter((account): account is CliUsageAccount =>
		isCliQuotaAgent(account.agent, providers),
	);
}
