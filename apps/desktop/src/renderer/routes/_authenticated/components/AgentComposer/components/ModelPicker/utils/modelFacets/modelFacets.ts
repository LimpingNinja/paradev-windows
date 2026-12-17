export type ModelFacet = { role: string; value: string };

export type FacetPair = {
	id: string;
	facets: ModelFacet[];
};

export type FacetFilter = Record<string, string>;

export function facetPairOf(
	id: string | null | undefined,
	facets: readonly ModelFacet[] | undefined,
): FacetPair | null {
	if (!id || !facets) return null;
	const seen = new Set<string>();
	const clean: ModelFacet[] = [];
	for (const facet of facets) {
		const role = facet.role.trim();
		const value = facet.value.trim();
		if (!role || !value || seen.has(role)) continue;
		seen.add(role);
		clean.push({ role, value });
	}
	return clean.length >= 2 ? { id, facets: clean } : null;
}

export function facetValue(pair: FacetPair, role: string): string | undefined {
	return pair.facets.find((facet) => facet.role === role)?.value;
}

export function facetRoles(pairs: readonly FacetPair[]): string[] {
	const roles: string[] = [];
	for (const pair of pairs)
		for (const facet of pair.facets)
			if (!roles.includes(facet.role)) roles.push(facet.role);
	return roles;
}

function matchesFilter(pair: FacetPair, filter: FacetFilter): boolean {
	return Object.entries(filter).every(
		([role, value]) => !value || facetValue(pair, role) === value,
	);
}

export function filterFacetPairs(
	pairs: readonly FacetPair[],
	filter: FacetFilter,
): FacetPair[] {
	return pairs.filter((pair) => matchesFilter(pair, filter));
}

function uniqueSorted(values: string[]): string[] {
	return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

export function facetFilterOptions(
	pairs: readonly FacetPair[],
	filter: FacetFilter,
): Record<string, string[]> {
	const options: Record<string, string[]> = {};
	for (const role of facetRoles(pairs)) {
		const others: FacetFilter = {};
		for (const [key, value] of Object.entries(filter))
			if (key !== role && value) others[key] = value;
		options[role] = uniqueSorted(
			filterFacetPairs(pairs, others).flatMap((pair) => {
				const value = facetValue(pair, role);
				return value ? [value] : [];
			}),
		);
	}
	return options;
}

export function pruneFacetFilter(
	pairs: readonly FacetPair[],
	filter: FacetFilter,
): FacetFilter {
	const roles = facetRoles(pairs);
	const kept: FacetFilter = {};
	for (const role of roles) {
		const value = filter[role];
		if (!value) continue;
		if (filterFacetPairs(pairs, { ...kept, [role]: value }).length > 0)
			kept[role] = value;
	}
	return kept;
}
