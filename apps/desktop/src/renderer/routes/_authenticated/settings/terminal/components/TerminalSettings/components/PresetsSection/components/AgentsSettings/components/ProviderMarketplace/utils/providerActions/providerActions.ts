import type { ProviderDescriptor } from "@superset/shared/chat-providers";

export type ProviderManageAction =
	| "install"
	| "update"
	| "rollback"
	| "remove"
	| "enable"
	| "disable";

export interface ProviderListing {
	provider: ProviderDescriptor;
	update: ProviderDescriptor | null;
	versions: ProviderDescriptor[];
	rollbackTarget: ProviderDescriptor | null;
}

export function compareVersions(a: string, b: string): number {
	const parse = (value: string) =>
		value.split(".").map((part) => Number.parseInt(part, 10));
	const left = parse(a);
	const right = parse(b);
	if (
		left.some((part) => Number.isNaN(part)) ||
		right.some((part) => Number.isNaN(part))
	) {
		return a.localeCompare(b);
	}
	for (let index = 0; index < Math.max(left.length, right.length); index++) {
		const diff = (left[index] ?? 0) - (right[index] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

export function isRemovedTombstone(provider: ProviderDescriptor): boolean {
	return (
		provider.source === "installed" &&
		provider.state === "unavailable" &&
		!provider.detail
	);
}

export function isCliMissingInstalled(provider: ProviderDescriptor): boolean {
	return (
		provider.source === "installed" &&
		provider.state === "unavailable" &&
		Boolean(provider.detail)
	);
}

export function groupProviderListings(
	providers: readonly ProviderDescriptor[],
): ProviderListing[] {
	const byId = new Map<string, ProviderDescriptor[]>();
	for (const provider of providers) {
		const group = byId.get(provider.id) ?? [];
		group.push(provider);
		byId.set(provider.id, group);
	}
	const listings: ProviderListing[] = [];
	for (const group of byId.values()) {
		const catalog = group
			.filter((item) => item.source === "catalog" && item.state === "available")
			.sort((a, b) => compareVersions(b.version, a.version));
		const installed = group.find((item) => item.source === "installed");
		const realInstalled =
			installed && !isRemovedTombstone(installed) ? installed : undefined;
		const base =
			realInstalled ??
			group.find((item) => item.source === "builtin") ??
			catalog[0] ??
			installed ??
			group[0];
		if (!base) continue;
		if (isRemovedTombstone(base) && catalog.length === 0) continue;
		const versions =
			base.source === "installed"
				? catalog.filter((item) => item.digest !== base.digest)
				: catalog.filter((item) => item.digest !== base.digest);
		const update =
			base.source === "installed"
				? (versions.find(
						(item) => compareVersions(item.version, base.version) > 0,
					) ?? null)
				: null;
		const rollbackTarget =
			base.source === "installed"
				? (versions
						.filter((item) => compareVersions(item.version, base.version) < 0)
						.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null)
				: null;
		listings.push({ provider: base, update, versions, rollbackTarget });
	}
	return listings.sort((a, b) =>
		a.provider.label.localeCompare(b.provider.label),
	);
}

export function providerActions(
	listing: ProviderListing,
	canManage: boolean,
): ProviderManageAction[] {
	if (!canManage) return [];
	const { provider, update, rollbackTarget } = listing;
	if (provider.source === "builtin") return [];
	if (provider.source === "catalog") {
		return provider.state === "available" ? ["install"] : [];
	}
	switch (provider.state) {
		case "ready":
			return [
				...(update ? (["update"] as const) : []),
				"disable",
				...(rollbackTarget ? (["rollback"] as const) : []),
				"remove",
			];
		case "disabled":
			return [
				"enable",
				...(update ? (["update"] as const) : []),
				...(rollbackTarget ? (["rollback"] as const) : []),
				"remove",
			];
		case "unavailable":
			return isRemovedTombstone(provider) ? [] : ["remove"];
		case "incompatible":
		case "signed-out":
			return ["remove"];
		case "available":
			return ["install"];
	}
}

export function actionDigest(
	listing: ProviderListing,
	action: ProviderManageAction,
): string {
	if (action === "update" && listing.update) return listing.update.digest;
	if (action === "rollback" && listing.rollbackTarget)
		return listing.rollbackTarget.digest;
	return listing.provider.digest;
}

export function actionProvider(
	listing: ProviderListing,
	action: ProviderManageAction,
): ProviderDescriptor {
	if (action === "update" && listing.update) return listing.update;
	if (action === "rollback" && listing.rollbackTarget)
		return listing.rollbackTarget;
	return listing.provider;
}

export function activeDigest(listing: ProviderListing): string | null {
	return listing.provider.source === "installed" &&
		!isRemovedTombstone(listing.provider)
		? listing.provider.digest
		: null;
}

export interface ConsentTarget {
	action: ProviderManageAction;
	digest: string;
	expectedActiveDigest?: string | null;
}

export function isConsentStale(
	listing: ProviderListing,
	target: ConsentTarget,
): boolean {
	if ((target.expectedActiveDigest ?? null) !== activeDigest(listing))
		return true;
	if (
		target.action === "install" ||
		target.action === "update" ||
		target.action === "rollback"
	) {
		const available = new Set<string>([
			...listing.versions.map((item) => item.digest),
			...(listing.provider.source === "catalog"
				? [listing.provider.digest]
				: []),
			...(listing.update ? [listing.update.digest] : []),
			...(listing.rollbackTarget ? [listing.rollbackTarget.digest] : []),
		]);
		if (!available.has(target.digest)) return true;
	}
	return false;
}

export function isCodeExecutingAction(action: ProviderManageAction): boolean {
	return (
		action === "install" ||
		action === "update" ||
		action === "rollback" ||
		action === "enable"
	);
}

export function providerStateTone(
	state: ProviderDescriptor["state"],
): "success" | "secondary" | "warning" | "destructive" | "outline" {
	switch (state) {
		case "ready":
			return "success";
		case "available":
			return "secondary";
		case "disabled":
		case "signed-out":
			return "warning";
		case "incompatible":
		case "unavailable":
			return "destructive";
	}
}
