import { describe, expect, test } from "bun:test";
import {
	facetFilterOptions,
	facetPairOf,
	facetRoles,
	filterFacetPairs,
	pruneFacetFilter,
} from "./modelFacets";

const pairs = [
	facetPairOf("pair-a", [
		{ role: "Lead", value: "Claude Opus 5.5 Medium" },
		{ role: "Sidekick", value: "SWE-2.1 Medium" },
	]),
	facetPairOf("pair-b", [
		{ role: "Lead", value: "Claude Opus 5.5 Medium" },
		{ role: "Sidekick", value: "GPT-5.6 High" },
	]),
	facetPairOf("acme-combo-1", [
		{ role: "Primary", value: "Acme-1" },
		{ role: "Reviewer", value: "Helper-2" },
	]),
].flatMap((pair) => (pair ? [pair] : []));

describe("facetPairOf", () => {
	test("reads roles and values from facets, not from the model id", () => {
		expect(pairs[2]).toEqual({
			id: "acme-combo-1",
			facets: [
				{ role: "Primary", value: "Acme-1" },
				{ role: "Reviewer", value: "Helper-2" },
			],
		});
		expect(facetPairOf("fusion-x-sidekick-y", undefined)).toBeNull();
		expect(facetPairOf("pair-a", [{ role: "Lead", value: "A" }])).toBeNull();
		expect(facetPairOf(null, pairs[0]?.facets)).toBeNull();
	});

	test("drops blank and duplicate roles", () => {
		expect(
			facetPairOf("pair-c", [
				{ role: "Lead", value: " A " },
				{ role: "Lead", value: "B" },
				{ role: "", value: "C" },
				{ role: "Sidekick", value: "D" },
			]),
		).toEqual({
			id: "pair-c",
			facets: [
				{ role: "Lead", value: "A" },
				{ role: "Sidekick", value: "D" },
			],
		});
	});
});

describe("facet filters", () => {
	test("filters to exact offered pairs only", () => {
		expect(
			filterFacetPairs(pairs, { Lead: "Acme-1", Sidekick: "GPT-5.6 High" }),
		).toEqual([]);
		expect(filterFacetPairs(pairs, { Primary: "Acme-1" })).toHaveLength(1);
		expect(facetRoles(pairs)).toEqual([
			"Lead",
			"Sidekick",
			"Primary",
			"Reviewer",
		]);
	});

	test("narrows each side to values offered with the other side", () => {
		expect(
			facetFilterOptions(pairs, { Lead: "Claude Opus 5.5 Medium" }),
		).toEqual(
			expect.objectContaining({
				Sidekick: ["GPT-5.6 High", "SWE-2.1 Medium"],
			}),
		);
		expect(
			facetFilterOptions(pairs, { Sidekick: "GPT-5.6 High" }).Lead,
		).toEqual(["Claude Opus 5.5 Medium"]);
	});

	test("prunes a filter that no offered pair matches", () => {
		expect(
			pruneFacetFilter(pairs, {
				Lead: "Claude Opus 5.5 Medium",
				Primary: "Acme-1",
			}),
		).toEqual({ Lead: "Claude Opus 5.5 Medium" });
	});
});
