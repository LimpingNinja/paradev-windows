import {
	type ProviderQuotaAccount,
	type ProviderUsageLogEntry,
	serveProvider,
} from "../sdk/src/index";
import { createExampleAdapter } from "./src/adapter";
import { exampleHistoryEntries, exampleQuotaAccounts } from "./src/usage";

serveProvider<ProviderQuotaAccount, ProviderUsageLogEntry>({
	createAdapter: (ctx) => createExampleAdapter(ctx),
	models: async () => ({
		models: [
			{
				id: "example-1",
				label: "Example One",
				efforts: [
					{ id: "brief", label: "Brief" },
					{ id: "standard", label: "Standard" },
				],
			},
			{
				id: "example-2",
				label: "Example Two",
				efforts: [
					{ id: "standard", label: "Standard" },
					{ id: "deep", label: "Deep" },
				],
			},
		],
		defaultModel: "example-1",
		defaultEffort: "standard",
		availability: "reported",
	}),
	quota: async () => exampleQuotaAccounts(),
	history: async () => exampleHistoryEntries(),
});
