import { describe, expect, it } from "bun:test";
import type { RawUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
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

describe("selectQuotaAccounts", () => {
	it("keeps read-only Muse and Devin logins separate from managed accounts", () => {
		const accounts = [account("claude"), account("muse"), account("devin")];
		expect(selectDisplayUsageAccounts(accounts).map((a) => a.agent)).toEqual([
			"claude",
		]);
		expect(selectCliAccounts(accounts).map((a) => a.agent)).toEqual([
			"muse",
			"devin",
		]);
	});
});
