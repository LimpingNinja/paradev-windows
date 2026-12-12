import type {
	MuseUsageAccount,
	RawUsageAccount,
	UsageAccount,
} from "renderer/hooks/host-service/useHostUsageQuota";

export function selectDisplayUsageAccounts(
	accounts: readonly RawUsageAccount[],
): UsageAccount[] {
	return accounts.filter(
		(account): account is UsageAccount => account.agent !== "muse",
	);
}

export function selectMuseAccounts(
	accounts: readonly RawUsageAccount[],
): MuseUsageAccount[] {
	return accounts.filter(
		(account): account is MuseUsageAccount => account.agent === "muse",
	);
}
