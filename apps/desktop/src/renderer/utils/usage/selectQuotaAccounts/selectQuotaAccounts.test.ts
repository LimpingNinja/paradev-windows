import { describe, expect, it } from "bun:test";
import type { RawUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import type { CliQuotaProvider } from "renderer/utils/usage/cliQuotaProviders";
import {
	mergeAuthoritativeUsageAccounts,
	mergeUsageAccounts,
	selectCliAccounts,
	selectDisplayUsageAccounts,
} from "./selectQuotaAccounts";

function account(agent: string): RawUsageAccount {
	return {
		agent: agent as RawUsageAccount["agent"],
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

	it("merges provider accounts without duplicating legacy ones", () => {
		const legacy = [account("claude"), account("muse")];
		const provider: RawUsageAccount[] = [
			{ ...account("muse"), plan: "dup" },
			account("acme"),
		];
		expect(
			mergeUsageAccounts(legacy, provider).map((a) => a.agent as string),
		).toEqual(["claude", "muse", "acme"]);
	});

	it("lets an authoritative provider reading win over a stale usage duplicate", () => {
		const usage = [account("claude"), account("muse")];
		const provider = [
			{ ...account("muse"), status: "signed_out" as const },
		];
		const merged = mergeAuthoritativeUsageAccounts(usage, provider, ["muse"]);
		expect(merged.map((a) => `${a.agent as string}:${a.status}`)).toEqual([
			"claude:ok",
			"muse:signed_out",
		]);
	});

	it("lets an authoritative empty provider response clear only provider agents", () => {
		const usage = [account("claude"), account("muse")];
		expect(
			mergeAuthoritativeUsageAccounts(usage, [], ["muse"]).map(
				(a) => a.agent as string,
			),
		).toEqual(["claude"]);
	});

	it("keeps usage accounts when the host has no provider procedure", () => {
		const usage = [account("claude"), account("muse")];
		expect(
			mergeAuthoritativeUsageAccounts(usage, null, ["muse"]).map(
				(a) => a.agent as string,
			),
		).toEqual(["claude", "muse"]);
	});

	it("keeps every account managed when no provider is registered", () => {
		const accounts = [account("claude"), account("grok")];
		expect(
			selectDisplayUsageAccounts(accounts, []).map((a) => a.agent),
		).toEqual(["claude", "grok"]);
		expect(selectCliAccounts(accounts, [])).toEqual([]);
	});
});
