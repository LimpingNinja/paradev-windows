import { expect, test } from "bun:test";
import {
	fetchProviderAccounts,
	mergeProviderAccounts,
	normalizeProviderAccounts,
} from "./provider-quota";
import type { UsageAccount } from "./types";

function rawAccount(overrides: Record<string, unknown> = {}) {
	return {
		agent: "example.studio",
		credentialKind: "subscription",
		accountKey: "provider:example:work",
		quotaIdentity: null,
		sourceLabel: "Example Studio",
		label: "Work",
		email: "work@example.com",
		plan: "Pro",
		status: "ok",
		statusDetail: null,
		windows: [
			{
				id: "weekly",
				label: "Weekly",
				usedPercent: 140,
				resetsAt: "2030-01-01T00:00:00.000Z",
			},
			{ id: "bad", label: "Bad", usedPercent: Number.NaN, resetsAt: null },
		],
		creditsBalance: null,
		extraUsage: null,
		selection: "/should/not/leak",
		isDefault: true,
		fetchedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

test("provider accounts normalize dates and clamp window usage", () => {
	const [account] = normalizeProviderAccounts([rawAccount()]);
	expect(account?.agent).toBe("example.studio");
	expect(account?.fetchedAt).toEqual(new Date("2026-01-01T00:00:00.000Z"));
	expect(account?.windows).toEqual([
		{
			id: "weekly",
			label: "Weekly",
			usedPercent: 100,
			resetsAt: new Date("2030-01-01T00:00:00.000Z"),
		},
	]);
	expect(account?.selection).toBeNull();
	expect(account?.isDefault).toBe(false);
});

test("malformed provider accounts are dropped, never shown as zero usage", () => {
	expect(normalizeProviderAccounts("nope")).toEqual([]);
	expect(
		normalizeProviderAccounts([
			rawAccount({ fetchedAt: "not-a-date" }),
			rawAccount({ accountKey: "" }),
			rawAccount({ status: "mystery" }),
			rawAccount({ credentialKind: "oauth" }),
			rawAccount({ agent: "" }),
		]),
	).toEqual([]);
});

test("accounts from providers that are not installed are filtered out", () => {
	const allowed = new Set(["example.studio", "example-studio"]);
	expect(normalizeProviderAccounts([rawAccount()], allowed)).toHaveLength(1);
	expect(
		normalizeProviderAccounts(
			[rawAccount({ agent: "other.provider" })],
			allowed,
		),
	).toEqual([]);
});

test("built-in accounts win over a dynamic duplicate", () => {
	const builtin = {
		agent: "claude",
		accountKey: "shared-key",
	} as UsageAccount;
	const merged = mergeProviderAccounts(
		[builtin],
		normalizeProviderAccounts([
			rawAccount({ agent: "claude", accountKey: "shared-key" }),
			rawAccount(),
		]),
	);
	expect(merged).toHaveLength(2);
	expect(merged[0]).toBe(builtin);
	expect(merged.map((account) => account.accountKey)).toEqual([
		"shared-key",
		"provider:example:work",
	]);
});

test("fetch only returns accounts for installed providers", async () => {
	const db = {} as never;
	const accounts = await fetchProviderAccounts(db, {
		providerQuota: async () => [
			rawAccount(),
			rawAccount({
				agent: "ghost.provider",
				accountKey: "provider:ghost",
			}),
		],
		providerSnapshot: () => ({
			providers: [
				{
					id: "example.studio",
					harness: "example-studio",
					source: "installed",
				},
				{
					id: "ghost.provider",
					harness: "ghost",
					source: "catalog",
				},
			],
		}),
	});
	expect(accounts.map((account) => account.agent)).toEqual(["example.studio"]);
});

test("a failing provider quota read returns no accounts", async () => {
	const db = {} as never;
	await expect(
		fetchProviderAccounts(db, {
			providerQuota: async () => {
				throw new Error("worker down");
			},
		}),
	).rejects.toThrow("worker down");
});
