import { describe, expect, it } from "bun:test";
import type { RawUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import type { CliQuotaProvider } from "renderer/utils/usage/cliQuotaProviders";
import {
	selectCliAccounts,
	selectDisplayUsageAccounts,
} from "./selectQuotaAccounts";

function account(agent: RawUsageAccount["agent"]): RawUsageAccount {
	return {
		agent,
		accountKey: agent,
		credentialKind: "subscription",
		sourceLabel: agent,
		email: null,
		plan: null,
		status: "ok",
		statusDetail: null,
		windows: [],
		creditsBalance: null,
		extraUsage: null,
		selection: null,
		isDefault: false,
		fetchedAt: new Date("2026-11-01T12:00:00Z"),
	};
}

const providers: CliQuotaProvider[] = [{ agent: "grok", label: "Grok" }];

describe("selectQuotaAccounts", () => {
	it("keeps registered CLI logins separate from managed accounts", () => {
		const accounts = [account("claude"), account("grok"), account("codex")];
		expect(
			selectDisplayUsageAccounts(accounts, providers).map((a) => a.agent),
		).toEqual(["claude", "codex"]);
		expect(selectCliAccounts(accounts, providers).map((a) => a.agent)).toEqual([
			"grok",
		]);
	});

	it("keeps every account managed when no provider is registered", () => {
		const accounts = [account("claude"), account("grok")];
		expect(
			selectDisplayUsageAccounts(accounts, []).map((a) => a.agent),
		).toEqual(["claude", "grok"]);
		expect(selectCliAccounts(accounts, [])).toEqual([]);
	});
});
