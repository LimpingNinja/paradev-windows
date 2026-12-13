export type FusionPair = {
	id: string;
	lead: string;
	sidekick: string;
};

const FUSION_ID = /^fusion-(.+)-sidekick-(.+)$/;

export function isFusionModelId(id: string | null | undefined): boolean {
	return id != null && FUSION_ID.test(id);
}

function humanizeIdPart(part: string): string {
	return part
		.split("-")
		.filter(Boolean)
		.map((token) =>
			/^\d/.test(token)
				? token
				: token.charAt(0).toUpperCase() + token.slice(1),
		)
		.join(" ")
		.replace(/\bSwe\b/g, "SWE")
		.replace(/(\d) (\d)/g, "$1.$2");
}

function pairFromLabel(
	label: string,
): { lead: string; sidekick: string } | null {
	const inner =
		label.match(/^Fusion\s*\((.*)\)\s*$/)?.[1] ??
		label.replace(/^Fusion\s*/i, "");
	const parts = inner
		.split(/\s+\+\s+/)
		.map((part) => part.trim())
		.filter(Boolean);
	if (parts.length < 2) return null;
	return { lead: parts[0] ?? "", sidekick: parts.slice(1).join(" + ") };
}

export function parseFusionPair(
	id: string | null | undefined,
	label?: string,
): FusionPair | null {
	if (!id) return null;
	const match = id.match(FUSION_ID);
	if (!match) return null;
	const fromLabel = label ? pairFromLabel(label) : null;
	return {
		id,
		lead: fromLabel?.lead ?? humanizeIdPart(match[1] ?? ""),
		sidekick: fromLabel?.sidekick ?? humanizeIdPart(match[2] ?? ""),
	};
}

/** Facets for the host model catalog: only pairs Devin actually offered. */
export function fusionFacets(
	id: string,
	label?: string,
): { role: string; value: string }[] | undefined {
	const pair = parseFusionPair(id, label);
	if (!pair) return undefined;
	return [
		{ role: "lead", value: pair.lead },
		{ role: "sidekick", value: pair.sidekick },
	];
}

export type FusionFilter = { lead?: string; sidekick?: string };

export function filterFusionPairs(
	pairs: FusionPair[],
	filter: FusionFilter,
): FusionPair[] {
	return pairs.filter(
		(pair) =>
			(!filter.lead || pair.lead === filter.lead) &&
			(!filter.sidekick || pair.sidekick === filter.sidekick),
	);
}

function uniqueSorted(values: string[]): string[] {
	return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

export function fusionFilterOptions(
	pairs: FusionPair[],
	filter: FusionFilter,
): { leads: string[]; sidekicks: string[] } {
	return {
		leads: uniqueSorted(
			filterFusionPairs(pairs, { sidekick: filter.sidekick }).map(
				(pair) => pair.lead,
			),
		),
		sidekicks: uniqueSorted(
			filterFusionPairs(pairs, { lead: filter.lead }).map(
				(pair) => pair.sidekick,
			),
		),
	};
}
