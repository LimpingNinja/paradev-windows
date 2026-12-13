import { expect, test } from "bun:test";
import { fetchProviderAccounts } from "../../trpc/router/usage/provider-quota";
import type { UsageAccount } from "../../trpc/router/usage/types";
import { mergeScopedQuotaAccounts } from "./index";

function account(over: Partial<UsageAccount> = {}): UsageAccount {
	return {
		agent: "muse" as UsageAccount["agent"],
		credentialKind: "subscription",
		accountKey: "muse-cli",
		quotaIdentity: null,
		sourceLabel: "Muse CLI",
		label: null,
		email: null,
		plan: null,
		status: "ok",
		statusDetail: null,
		windows: [
			{ id: "weekly", label: "Weekly", usedPercent: 10, resetsAt: null },
		],
		creditsBalance: null,
		extraUsage: null,
		selection: null,
		isDefault: false,
		fetchedAt: new Date("2026-01-01T00:00:00.000Z"),
		...over,
	};
}

test("distinct Muse profiles with one shared account key are both kept", () => {
	const merged = mergeScopedQuotaAccounts([
		{ configId: "profile-work", accounts: [account()] },
		{
			configId: "profile-personal",
			accounts: [
				account({
					windows: [
						{ id: "weekly", label: "Weekly", usedPercent: 80, resetsAt: null },
					],
				}),
			],
		},
	]);
	expect(merged).toHaveLength(2);
	expect(merged.map((a) => a.accountKey)).toEqual([
		"muse-cli",
		"muse-cli@profile-personal",
	]);
	expect(merged.map((a) => a.windows[0]?.usedPercent)).toEqual([10, 80]);
});

test("distinct Devin teams sharing an email are both kept", () => {
	const devin = (usedPercent: number) =>
		account({
			agent: "devin" as UsageAccount["agent"],
			accountKey: "devin-cli",
			sourceLabel: "Devin CLI",
			email: "same@example.com",
			windows: [{ id: "daily", label: "Daily", usedPercent, resetsAt: null }],
		});
	const merged = mergeScopedQuotaAccounts([
		{ configId: "team-a", accounts: [devin(20)] },
		{ configId: "team-b", accounts: [devin(60)] },
	]);
	expect(merged).toHaveLength(2);
	expect(merged.map((a) => a.windows[0]?.usedPercent)).toEqual([20, 60]);
	expect(merged.every((a) => a.email === "same@example.com")).toBe(true);
});

test("the same quota account reported by two profiles dedupes to one", () => {
	const same = () => account({ quotaIdentity: "acct-stable-1" });
	const merged = mergeScopedQuotaAccounts([
		{ configId: "p1", accounts: [same()] },
		{ configId: "p2", accounts: [same()] },
	]);
	expect(merged).toHaveLength(1);
	const withinOneProfile = mergeScopedQuotaAccounts([
		{ configId: "p1", accounts: [account(), account()] },
	]);
	expect(withinOneProfile).toHaveLength(1);
	const distinctQuota = mergeScopedQuotaAccounts([
		{ configId: "p1", accounts: [account({ quotaIdentity: "team-1" })] },
		{ configId: "p1", accounts: [account({ quotaIdentity: "team-2" })] },
	]);
	expect(distinctQuota).toHaveLength(2);
});

test("merged Muse and Devin accounts survive the usage reader unchanged", async () => {
	const merged = mergeScopedQuotaAccounts([
		{ configId: "profile-work", accounts: [account()] },
		{
			configId: "profile-personal",
			accounts: [
				account({
					windows: [
						{ id: "weekly", label: "Weekly", usedPercent: 80, resetsAt: null },
					],
				}),
			],
		},
		{
			configId: "team-a",
			accounts: [
				account({
					agent: "devin" as UsageAccount["agent"],
					accountKey: "devin-cli",
					email: "same@example.com",
				}),
			],
		},
		{
			configId: "team-b",
			accounts: [
				account({
					agent: "devin" as UsageAccount["agent"],
					accountKey: "devin-cli",
					email: "same@example.com",
					windows: [
						{ id: "weekly", label: "Weekly", usedPercent: 55, resetsAt: null },
					],
				}),
			],
		},
	]);
	const read = await fetchProviderAccounts({} as never, {
		providerQuota: async () => merged,
		providerSnapshot: () => ({
			providers: [
				{ id: "muse", harness: "muse-msp", source: "installed" },
				{ id: "devin", harness: "devin-acp", source: "installed" },
			],
		}),
	});
	expect(read.map((a) => `${a.agent}:${a.accountKey}`)).toEqual([
		"muse:muse-cli",
		"muse:muse-cli@profile-personal",
		"devin:devin-cli",
		"devin:devin-cli@team-b",
	]);
	expect(read.map((a) => a.windows[0]?.usedPercent)).toEqual([10, 80, 10, 55]);
});
