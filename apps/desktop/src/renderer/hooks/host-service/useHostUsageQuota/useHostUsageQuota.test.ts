import { describe, expect, it } from "bun:test";
import { selectCliAccounts } from "renderer/utils/usage/selectQuotaAccounts";
import {
	effectiveQuotaProviders,
	fetchProviderQuota,
	HOST_USAGE_QUOTA_QUERY_KEY,
	hostUsageQuotaQueryKey,
	LEGACY_CLI_QUOTA_PROVIDERS,
	PROVIDER_USAGE_QUOTA_QUERY_KEY,
	providerUsageQuotaQueryKey,
	quotaInput,
	resolveEffectiveHostUrl,
} from "./useHostUsageQuota";

describe("resolveEffectiveHostUrl", () => {
	const last = { hostUrl: "http://127.0.0.1:9", organizationId: "org-a" };
	it("keeps the last host only for the same organization", () => {
		expect(resolveEffectiveHostUrl(null, "org-a", last)).toBe(
			"http://127.0.0.1:9",
		);
		expect(resolveEffectiveHostUrl(null, "org-b", last)).toBeNull();
		expect(resolveEffectiveHostUrl(null, null, last)).toBeNull();
	});
	it("uses a current host as-is", () => {
		expect(resolveEffectiveHostUrl("http://h2", "org-b", last)).toBe(
			"http://h2",
		);
	});
});

describe("quota query keys", () => {
	it("scope cache by organization and keep the legacy shape without one", () => {
		expect(hostUsageQuotaQueryKey("http://h", "org-a")).not.toEqual(
			hostUsageQuotaQueryKey("http://h", "org-b"),
		);
		expect(hostUsageQuotaQueryKey("http://h", null)).toEqual([
			...HOST_USAGE_QUOTA_QUERY_KEY,
			"http://h",
		]);
		expect(providerUsageQuotaQueryKey("http://h", "org-a")).toEqual([
			...PROVIDER_USAGE_QUOTA_QUERY_KEY,
			"http://h",
			"org-a",
		]);
	});
});

describe("quotaInput legacy flags", () => {
	it("sets includeMuse and includeDevin explicitly with an empty registry", () => {
		expect(quotaInput([])).toMatchObject({
			includeCliAgents: true,
			includeMuse: true,
			includeDevin: true,
		});
		expect(quotaInput([], true)).toMatchObject({
			forceRefresh: true,
			includeMuse: true,
			includeDevin: true,
		});
		expect(LEGACY_CLI_QUOTA_PROVIDERS.map((p) => p.agent)).toEqual([
			"muse",
			"devin",
		]);
	});
});

describe("effectiveQuotaProviders", () => {
	const fixture = [
		{ agent: "muse", accountKey: "muse-cli" },
		{ agent: "devin", accountKey: "devin-cli" },
		{ agent: "claude", accountKey: "system" },
	] as never[];
	it("classifies legacy muse and devin rows as CLI quota with an empty registry", () => {
		expect(
			selectCliAccounts(fixture, effectiveQuotaProviders([], true)).map(
				(a) => a.agent as string,
			),
		).toEqual(["muse", "devin"]);
		expect(
			selectCliAccounts(fixture, effectiveQuotaProviders([], false)),
		).toEqual([]);
	});
});

describe("fetchProviderQuota", () => {
	it("returns null on a legacy host without the procedure", async () => {
		await expect(fetchProviderQuota("http://host", {})).resolves.toBeNull();
		await expect(
			fetchProviderQuota("http://host", {
				providers: {
					quota: {
						query: async () => {
							throw new Error('No procedure found on path "providers.quota"');
						},
					},
				},
			}),
		).resolves.toBeNull();
	});

	it("returns an authoritative empty list from a current host", async () => {
		await expect(
			fetchProviderQuota("http://host", {
				providers: { quota: { query: async () => [] } },
			}),
		).resolves.toEqual([]);
	});

	it("propagates transient failures so cached accounts stay visible", async () => {
		await expect(
			fetchProviderQuota("http://host", {
				providers: {
					quota: {
						query: async () => {
							throw new Error("connection reset");
						},
					},
				},
			}),
		).rejects.toThrow("connection reset");
	});

	it("returns provider accounts from a current host", async () => {
		const account = { agent: "muse", accountKey: "m" };
		const result = await fetchProviderQuota("http://host", {
			providers: {
				quota: {
					query: async () => [account],
				},
			},
		} as never);
		expect(result).toHaveLength(1);
		expect(String(result?.[0]?.agent)).toBe("muse");
		expect(result?.[0]?.accountKey).toBe("m");
	});
});
