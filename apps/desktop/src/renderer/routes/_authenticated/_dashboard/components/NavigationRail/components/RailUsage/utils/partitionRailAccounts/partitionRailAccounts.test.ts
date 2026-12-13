import { describe, expect, it } from "bun:test";
import {
	disabledQuotaAgents,
	hiddenQuotaAgents,
	provisionalCliAccounts,
	withoutDisabledAccounts,
	withoutProvisionalCliAccounts,
} from "./partitionRailAccounts";

const accounts = [
	{ agent: "claude", accountKey: "c" },
	{ agent: "grok", accountKey: "g" },
	{ agent: "muse", accountKey: "m" },
	{ agent: "acme", accountKey: "a" },
];
const cliAgents = ["grok"];

describe("partitionRailAccounts", () => {
	it("treats unknown agents as provisional CLI while the snapshot loads", () => {
		expect(
			provisionalCliAccounts(accounts, false, cliAgents).map((a) => a.agent),
		).toEqual(["muse", "acme"]);
		expect(
			withoutProvisionalCliAccounts(accounts, false, cliAgents).map(
				(a) => a.agent,
			),
		).toEqual(["claude", "grok"]);
	});

	it("uses the loaded snapshot classification once known", () => {
		expect(provisionalCliAccounts(accounts, true, cliAgents)).toEqual([]);
		expect(
			withoutProvisionalCliAccounts(accounts, true, cliAgents).map(
				(a) => a.agent,
			),
		).toEqual(["claude", "grok", "muse", "acme"]);
	});

	it("hides unavailable tombstones and agents absent from a known snapshot", () => {
		const descriptors = [
			{ id: "muse", harness: "muse-msp", state: "unavailable" },
			{ id: "acme", harness: "acme-cli", state: "ready" },
			{ id: "old", harness: "old-cli", state: "incompatible" },
		];
		const hidden = hiddenQuotaAgents(descriptors, true, accounts);
		expect(hidden.has("muse")).toBe(true);
		expect(hidden.has("muse-msp")).toBe(true);
		expect(hidden.has("old")).toBe(true);
		expect(hidden.has("acme")).toBe(false);
		expect(hidden.has("claude")).toBe(false);
		expect(
			withoutDisabledAccounts(accounts, hidden).map((a) => a.agent),
		).toEqual(["claude", "grok", "acme"]);
		const absent = hiddenQuotaAgents(
			[{ id: "acme", harness: "acme-cli", state: "ready" }],
			true,
			[...accounts, { agent: "gone", accountKey: "gone-1" }],
		);
		expect(absent.has("gone")).toBe(true);
		expect(absent.has("muse")).toBe(true);
		expect(absent.has("claude")).toBe(false);
		expect(hiddenQuotaAgents(descriptors, false, accounts).size).toBe(0);
	});

	it("recognizes muse and devin rows on a legacy host with an empty registry", () => {
		const legacyAccounts = [
			{ agent: "muse", accountKey: "m" },
			{ agent: "devin", accountKey: "d" },
			{ agent: "gone", accountKey: "g" },
		];
		const legacyHidden = hiddenQuotaAgents([], true, legacyAccounts, true);
		expect(legacyHidden.has("muse")).toBe(false);
		expect(legacyHidden.has("devin")).toBe(false);
		expect(legacyHidden.has("gone")).toBe(true);
		const modernHidden = hiddenQuotaAgents([], true, legacyAccounts, false);
		expect(modernHidden.has("muse")).toBe(true);
		expect(modernHidden.has("devin")).toBe(true);
	});

	it("hides disabled providers by id and harness only from a known snapshot", () => {
		const descriptors = [
			{ id: "muse", harness: "muse-msp", state: "disabled" },
			{ id: "acme", harness: "acme-cli", state: "ready" },
		];
		expect(disabledQuotaAgents(descriptors, false).size).toBe(0);
		const blocked = disabledQuotaAgents(descriptors, true);
		expect([...blocked].sort()).toEqual(["muse", "muse-msp"]);
		expect(
			withoutDisabledAccounts(accounts, blocked).map((a) => a.agent),
		).toEqual(["claude", "grok", "acme"]);
	});
});
