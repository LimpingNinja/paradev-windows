import { describe, expect, it } from "bun:test";
import type { RawUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import {
	selectDisplayUsageAccounts,
	selectMuseAccounts,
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
	it("excludes Muse from display accounts and selects it separately", () => {
		const accounts = [account("claude"), account("muse")];
		expect(selectDisplayUsageAccounts(accounts).map((a) => a.agent)).toEqual([
			"claude",
		]);
		expect(selectMuseAccounts(accounts).map((a) => a.agent)).toEqual(["muse"]);
	});
});
