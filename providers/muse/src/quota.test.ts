import { describe, expect, it } from "bun:test";
import { fetchMuseAccounts, mapMuseUsage } from "./quota";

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

describe("fetchMuseAccounts", () => {
	it("runs the selected command and maps an ok account with valid dates", async () => {
		const calls: string[][] = [];
		const accounts = await fetchMuseAccounts({
			command: "muse-custom",
			runner: async (command, args) => {
				calls.push([command, ...args]);
				return {
					stdout: JSON.stringify({
						allowance: {
							asOfMs: 1_797_053_232_724,
							tier: "Muse Code Max Usage",
							window: { resetsAtMs: 1_797_071_115_000, usedPercent: 3 },
						},
					}),
				};
			},
		});
		expect(calls).toEqual([["muse-custom", "usage", "--json"]]);
		expect(accounts).toHaveLength(1);
		expect(accounts[0]?.status).toBe("ok");
		expect(accounts[0]?.fetchedAt).toEqual(new Date(1_797_053_232_724));
		expect(accounts[0]?.windows[0]?.resetsAt).toEqual(
			new Date(1_797_071_115_000),
		);
	});

	it("reports signed_out, missing binary and unreadable output distinctly", async () => {
		const signedOut = await fetchMuseAccounts({
			runner: async () => {
				throw Object.assign(new Error("exit 1"), {
					stderr: "Error: not logged in",
				});
			},
		});
		expect(signedOut[0]?.status).toBe("signed_out");

		const missing = await fetchMuseAccounts({
			runner: async () => {
				throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
			},
		});
		expect(missing).toEqual([]);

		const unreadable = await fetchMuseAccounts({
			runner: async () => ({ stdout: "not json" }),
		});
		expect(unreadable[0]?.status).toBe("unavailable");
		expect(unreadable[0]?.windows).toEqual([]);
	});
});
