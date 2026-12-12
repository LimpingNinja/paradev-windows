import type {
	CliUsageAccount,
	RawUsageAccount,
	UsageAccount,
} from "renderer/hooks/host-service/useHostUsageQuota";

export const CLI_QUOTA_LABELS = { muse: "Muse Code", devin: "Devin" };

export function selectDisplayUsageAccounts(
	accounts: readonly RawUsageAccount[],
): UsageAccount[] {
	return accounts.filter(
		(account): account is UsageAccount => !(account.agent in CLI_QUOTA_LABELS),
	);
}

export function selectCliAccounts(
	accounts: readonly RawUsageAccount[],
): CliUsageAccount[] {
	return accounts.filter(
		(account): account is CliUsageAccount => account.agent in CLI_QUOTA_LABELS,
	);
}
