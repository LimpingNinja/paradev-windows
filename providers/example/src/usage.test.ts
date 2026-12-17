import { describe, expect, it } from "bun:test";
import { exampleHistoryEntries, exampleQuotaAccounts } from "./usage";

const STATUSES = [
	"ok",
	"token_expired",
	"token_stale",
	"unavailable",
	"signed_out",
];

describe("example quota accounts", () => {
	it("matches the host UsageAccount wire contract the worker must return", () => {
		const accounts = exampleQuotaAccounts(new Date("2026-01-01T00:00:00.000Z"));
		expect(accounts).toHaveLength(1);
		const account = accounts[0];
		if (!account) throw new Error("expected one account");
		expect(account.credentialKind).toBe("subscription");
		expect(account.accountKey.length).toBeGreaterThan(0);
		expect(account.sourceLabel.length).toBeGreaterThan(0);
		expect(account.email).toBeNull();
		expect(account.plan).toBe("Example Demo");
		expect(STATUSES).toContain(account.status);
		expect(account.statusDetail).toBeNull();
		expect(account.isDefault).toBe(true);
		expect(Number.isNaN(Date.parse(account.fetchedAt))).toBe(false);
		expect(account.windows.map((window) => window.id)).toEqual([
			"daily",
			"weekly",
		]);
		for (const window of account.windows) {
			expect(window.label.length).toBeGreaterThan(0);
			expect(window.usedPercent).toBeGreaterThanOrEqual(0);
			expect(window.usedPercent).toBeLessThanOrEqual(100);
			expect(
				window.resetsAt === null || !Number.isNaN(Date.parse(window.resetsAt)),
			).toBe(true);
		}
		const wire = JSON.parse(JSON.stringify(account)) as Record<string, unknown>;
		expect(wire.agent).toBeUndefined();
		expect(wire.selection).toBeUndefined();
		expect(wire.creditsBalance).toBeUndefined();
		expect(wire.extraUsage).toBeUndefined();
		expect(wire.used).toBeUndefined();
		expect(wire.limit).toBeUndefined();
	});

	it("returns typed empty history until the demo records real usage", () => {
		expect(exampleHistoryEntries()).toEqual([]);
	});
});
