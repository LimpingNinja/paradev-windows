import { describe, expect, it } from "bun:test";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	actionDigest,
	actionProvider,
	activeDigest,
	compareVersions,
	groupProviderListings,
	isCliMissingInstalled,
	isCodeExecutingAction,
	isConsentStale,
	isRemovedTombstone,
	providerActions,
} from "./providerActions";

function firstListing(providers: ProviderDescriptor[]) {
	const listing = groupProviderListings(providers)[0];
	if (!listing) throw new Error("Expected a provider listing");
	return listing;
}

function provider(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
		id: "acme-agent",
		harness: "acme-agent",
		label: "Acme Agent",
		version: "1.2.0",
		description: "Acme",
		publisher: "acme",
		capabilities: ["chat"],
		access: ["workspace", "process"],
		binary: "acme",
		source: "installed",
		state: "ready",
		digest: "sha256:installed",
		...overrides,
	};
}

describe("groupProviderListings", () => {
	it("pairs a staged catalog digest as the update for an installed provider", () => {
		const listings = groupProviderListings([
			provider(),
			provider({
				source: "catalog",
				state: "available",
				version: "1.3.0",
				digest: "sha256:catalog",
			}),
		]);
		expect(listings).toHaveLength(1);
		const listing = firstListing([
			provider(),
			provider({
				source: "catalog",
				state: "available",
				version: "1.3.0",
				digest: "sha256:catalog",
			}),
		]);
		expect(listing.update?.version).toBe("1.3.0");
		expect(actionDigest(listing, "update")).toBe("sha256:catalog");
	});

	it("does not treat the same digest as an update", () => {
		const listings = groupProviderListings([
			provider(),
			provider({ source: "catalog", state: "available" }),
		]);
		expect(listings[0]?.update).toBeNull();
	});

	it("keeps unknown installed providers as their own listing", () => {
		const listings = groupProviderListings([
			provider({ id: "unknown-x", harness: "unknown-x", label: "Unknown X" }),
		]);
		expect(listings[0]?.provider.id).toBe("unknown-x");
	});

	it("does not let a removed tombstone hide a staged reinstall version", () => {
		const listing = firstListing([
			provider({ state: "unavailable", version: "1.2.0" }),
			provider({
				source: "catalog",
				state: "available",
				version: "1.2.0",
				digest: "sha256:reinstall",
			}),
		]);
		expect(listing.provider.source).toBe("catalog");
		expect(listing.provider.digest).toBe("sha256:reinstall");
		expect(providerActions(listing, true)).toEqual(["install"]);
	});

	it("hides a removed tombstone with no staged versions instead of offering a remove that always fails", () => {
		const tombstone = provider({ state: "unavailable" });
		expect(isRemovedTombstone(tombstone)).toBe(true);
		expect(isCliMissingInstalled(tombstone)).toBe(false);
		expect(groupProviderListings([tombstone])).toEqual([]);
	});

	it("keeps an installed provider whose CLI is missing, with a working remove", () => {
		const missing = provider({
			state: "unavailable",
			detail:
				"acme was not found on this machine, so this provider cannot start yet.",
		});
		expect(isRemovedTombstone(missing)).toBe(false);
		expect(isCliMissingInstalled(missing)).toBe(true);
		const listing = firstListing([missing]);
		expect(listing.provider.state).toBe("unavailable");
		expect(activeDigest(listing)).toBe("sha256:installed");
		expect(providerActions(listing, true)).toEqual(["remove"]);
	});

	it("keeps the installed identity of a CLI-missing provider when versions are staged", () => {
		const listing = firstListing([
			provider({
				state: "unavailable",
				detail: "acme was not found on this machine.",
			}),
			provider({
				source: "catalog",
				state: "available",
				version: "1.3.0",
				digest: "sha256:catalog",
			}),
		]);
		expect(listing.provider.source).toBe("installed");
		expect(listing.update?.version).toBe("1.3.0");
		expect(listing.versions).toHaveLength(1);
	});

	it("does not let a disabled provider hide staged versions", () => {
		const listing = firstListing([
			provider({ state: "disabled" }),
			provider({
				source: "catalog",
				state: "available",
				version: "1.3.0",
				digest: "sha256:catalog",
			}),
			provider({
				source: "catalog",
				state: "available",
				version: "1.1.0",
				digest: "sha256:prior",
			}),
		]);
		expect(listing.provider.state).toBe("disabled");
		expect(listing.versions.map((item) => item.version)).toEqual([
			"1.3.0",
			"1.1.0",
		]);
		expect(listing.update?.version).toBe("1.3.0");
	});

	it("uses the highest staged version below the installed one as the rollback target", () => {
		const listing = firstListing([
			provider({ version: "2.0.0", digest: "sha256:v2" }),
			provider({
				source: "catalog",
				state: "available",
				version: "1.1.0",
				digest: "sha256:v11",
				publisher: "acme-old",
				access: ["workspace"],
			}),
			provider({
				source: "catalog",
				state: "available",
				version: "1.9.0",
				digest: "sha256:v19",
			}),
			provider({
				source: "catalog",
				state: "available",
				version: "2.1.0",
				digest: "sha256:v21",
			}),
		]);
		expect(listing.rollbackTarget?.version).toBe("1.9.0");
		expect(actionDigest(listing, "rollback")).toBe("sha256:v19");
		expect(actionProvider(listing, "rollback").version).toBe("1.9.0");
		expect(providerActions(listing, true)).toContain("rollback");
	});

	it("compares provider versions as numbers", () => {
		expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
		expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
	});
});

describe("providerActions", () => {
	it("offers lifecycle actions for a ready installed provider", () => {
		const listing = firstListing([provider()]);
		expect(providerActions(listing, true)).toEqual(["disable", "remove"]);
	});

	it("offers rollback only when a prior staged version is known", () => {
		const listing = firstListing([
			provider({ version: "2.0.0" }),
			provider({
				source: "catalog",
				state: "available",
				version: "1.0.0",
				digest: "sha256:prior",
			}),
		]);
		expect(providerActions(listing, true)).toEqual([
			"disable",
			"rollback",
			"remove",
		]);
	});

	it("offers install only for an available catalog provider", () => {
		const listing = firstListing([
			provider({ source: "catalog", state: "available" }),
		]);
		expect(providerActions(listing, true)).toEqual(["install"]);
	});

	it("offers enable for a disabled installed provider and no actions without management rights", () => {
		const listing = firstListing([provider({ state: "disabled" })]);
		expect(providerActions(listing, true)[0]).toBe("enable");
		expect(providerActions(listing, false)).toEqual([]);
	});

	it("never offers install actions for built-ins", () => {
		const listing = firstListing([
			provider({ source: "builtin", id: "claude" }),
		]);
		expect(providerActions(listing, true)).toEqual([]);
	});

	it("still offers remove for an incompatible installed provider", () => {
		const listing = firstListing([provider({ state: "incompatible" })]);
		expect(providerActions(listing, true)).toEqual(["remove"]);
	});
});

describe("isConsentStale", () => {
	it("captures the active digest at consent time and null for fresh installs", () => {
		expect(activeDigest(firstListing([provider()]))).toBe("sha256:installed");
		expect(
			activeDigest(
				firstListing([provider({ source: "catalog", state: "available" })]),
			),
		).toBeNull();
		expect(
			activeDigest(
				firstListing([
					provider({ state: "unavailable" }),
					provider({
						source: "catalog",
						state: "available",
						digest: "sha256:reinstall",
					}),
				]),
			),
		).toBeNull();
	});

	it("is not stale when the active digest and target are unchanged", () => {
		const listing = firstListing([
			provider({ version: "2.0.0", digest: "sha256:v2" }),
			provider({
				source: "catalog",
				state: "available",
				version: "1.9.0",
				digest: "sha256:v19",
			}),
		]);
		expect(
			isConsentStale(listing, {
				action: "rollback",
				digest: "sha256:v19",
				expectedActiveDigest: "sha256:v2",
			}),
		).toBe(false);
		expect(
			isConsentStale(listing, {
				action: "disable",
				digest: "sha256:v2",
				expectedActiveDigest: "sha256:v2",
			}),
		).toBe(false);
	});

	it("is stale when the active digest changed after consent opened", () => {
		const listing = firstListing([provider({ digest: "sha256:other" })]);
		expect(
			isConsentStale(listing, {
				action: "disable",
				digest: "sha256:installed",
				expectedActiveDigest: "sha256:installed",
			}),
		).toBe(true);
	});

	it("is stale when a fresh install was installed by someone else meanwhile", () => {
		const listing = firstListing([provider()]);
		expect(
			isConsentStale(listing, {
				action: "install",
				digest: "sha256:installed",
				expectedActiveDigest: null,
			}),
		).toBe(true);
	});

	it("is stale when the approved target version is no longer staged", () => {
		const listing = firstListing([provider({ version: "2.0.0" })]);
		expect(
			isConsentStale(listing, {
				action: "rollback",
				digest: "sha256:gone",
				expectedActiveDigest: "sha256:installed",
			}),
		).toBe(true);
	});
});

describe("isCodeExecutingAction", () => {
	it("requires consent acknowledgement for actions that activate code", () => {
		expect(isCodeExecutingAction("install")).toBe(true);
		expect(isCodeExecutingAction("enable")).toBe(true);
		expect(isCodeExecutingAction("disable")).toBe(false);
		expect(isCodeExecutingAction("remove")).toBe(false);
	});
});
