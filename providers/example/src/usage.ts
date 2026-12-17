import type {
	ProviderQuotaAccount,
	ProviderUsageLogEntry,
} from "../../sdk/src/index";

export function exampleQuotaAccounts(
	now: Date = new Date(),
): ProviderQuotaAccount[] {
	const dayMs = 24 * 60 * 60 * 1000;
	return [
		{
			credentialKind: "subscription",
			accountKey: "example-demo-account",
			quotaIdentity: "example-demo",
			sourceLabel: "Example demo account",
			label: "Example Demo",
			email: null,
			plan: "Example Demo",
			status: "ok",
			statusDetail: null,
			windows: [
				{
					id: "daily",
					label: "Daily requests",
					usedPercent: 3,
					resetsAt: new Date(now.getTime() + dayMs).toISOString(),
				},
				{
					id: "weekly",
					label: "Weekly requests",
					usedPercent: 12,
					resetsAt: new Date(now.getTime() + 7 * dayMs).toISOString(),
				},
			],
			isDefault: true,
			fetchedAt: now.toISOString(),
		},
	];
}

export function exampleHistoryEntries(): ProviderUsageLogEntry[] {
	return [];
}
