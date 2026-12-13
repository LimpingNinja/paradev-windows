import { describe, expect, it } from "bun:test";
import { cliChatProviders } from "@superset/chat/core";
import { quotaInput, requestedCliReaders } from "./cli-quota";
import { fetchMuseAccounts, mapMuseUsage } from "./quota-muse";

describe("mapMuseUsage", () => {
	it("maps the live CLI allowance to current and weekly windows", () => {
		const summary = mapMuseUsage({
			schemaVersion: 1,
			hint: null,
			reason: null,
			allowance: {
				asOfMs: 1_797_053_232_724,
				source: "mint",
				tier: "Muse Code Max Usage",
				window: { resetsAtMs: 1_797_071_115_000, usedPercent: 1 },
				weekly: { resetsAtMs: 1_797_206_400_000, usedPercent: 24.4 },
			},
		});
		expect(summary).toEqual({
			plan: "Muse Code Max Usage",
			observedAt: new Date(1_797_053_232_724),
			windows: [
				{
					id: "window",
					label: "Current window",
					usedPercent: 1,
					resetsAt: new Date(1_797_071_115_000),
				},
				{
					id: "weekly",
					label: "Weekly",
					usedPercent: 24,
					resetsAt: new Date(1_797_206_400_000),
				},
			],
		});
	});

	it("keeps a window whose reset stamp is missing", () => {
		const summary = mapMuseUsage({
			allowance: {
				tier: "Muse Code Max Usage",
				weekly: { usedPercent: 130 },
			},
		});
		expect(summary?.windows).toEqual([
			{ id: "weekly", label: "Weekly", usedPercent: 130, resetsAt: null },
		]);
		expect(summary?.observedAt).toBeNull();
	});

	it("returns null when the allowance carries no usable window", () => {
		expect(mapMuseUsage({ allowance: null, reason: "unavailable" })).toBeNull();
		expect(mapMuseUsage({ allowance: { tier: "x", window: {} } })).toBeNull();
		expect(mapMuseUsage(null)).toBeNull();
		expect(mapMuseUsage("usage")).toBeNull();
	});
});

it("reads Muse quota through its own legacy flag and the shared flag", () => {
	const provider = cliChatProviders.find((entry) => entry.agent === "muse");
	expect(provider?.label).toBe("Muse Code");
	expect(provider?.legacyFlag).toBe("includeMuse");
	expect(requestedCliReaders(quotaInput.parse({ includeMuse: true }))).toEqual([
		fetchMuseAccounts,
	]);
	expect(
		requestedCliReaders(quotaInput.parse({ includeCliAgents: true })),
	).toContain(fetchMuseAccounts);
	expect(requestedCliReaders(undefined)).not.toContain(fetchMuseAccounts);
});
