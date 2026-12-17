import { describe, expect, test } from "bun:test";
import {
	filterFusionPairs,
	fusionFacets,
	fusionFilterOptions,
	isFusionModelId,
	parseFusionPair,
} from "./fusion";

const pairs = [
	parseFusionPair(
		"fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
		"Fusion (Claude Opus 5.5 Medium + SWE-2.1 Medium)",
	),
	parseFusionPair(
		"fusion-claude-opus-5-5-medium-sidekick-gpt-5-6-high",
		"Fusion (Claude Opus 5.5 Medium + GPT-5.6 High)",
	),
	parseFusionPair(
		"fusion-gpt-5-6-sidekick-swe-2-1-medium",
		"Fusion (GPT-5.6 + SWE-2.1 Medium)",
	),
].flatMap((pair) => (pair ? [pair] : []));

describe("parseFusionPair", () => {
	test("reads lead and sidekick from the offered label", () => {
		expect(pairs[0]).toEqual({
			id: "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
			lead: "Claude Opus 5.5 Medium",
			sidekick: "SWE-2.1 Medium",
		});
	});

	test("keeps a lead label that has no effort word as offered", () => {
		expect(pairs[2]?.lead).toBe("GPT-5.6");
	});

	test("falls back to the id parts when the label has no pair", () => {
		expect(
			parseFusionPair("fusion-swe-2-1-medium-sidekick-swe-2-1-low", "Fusion"),
		).toEqual({
			id: "fusion-swe-2-1-medium-sidekick-swe-2-1-low",
			lead: "SWE 2.1 Medium",
			sidekick: "SWE 2.1 Low",
		});
	});

	test("rejects non-fusion and collapsed primary ids", () => {
		expect(isFusionModelId("swe-2-1-medium")).toBe(false);
		expect(parseFusionPair("fusion-claude-opus-5-5-medium")).toBeNull();
		expect(parseFusionPair(null)).toBeNull();
	});

	test("exposes the pair as lead and sidekick facets", () => {
		expect(
			fusionFacets(
				"fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
				"Fusion (Claude Opus 5.5 Medium + SWE-2.1 Medium)",
			),
		).toEqual([
			{ role: "lead", value: "Claude Opus 5.5 Medium" },
			{ role: "sidekick", value: "SWE-2.1 Medium" },
		]);
		expect(fusionFacets("swe-2-1-medium", "SWE-2.1 Medium")).toBeUndefined();
	});
});

describe("fusion filters", () => {
	test("filters to exact offered pairs only", () => {
		expect(
			filterFusionPairs(pairs, { lead: "GPT-5.6", sidekick: "GPT-5.6 High" }),
		).toEqual([]);
		expect(filterFusionPairs(pairs, { lead: "GPT-5.6" })).toHaveLength(1);
	});

	test("narrows each side to values offered with the other side", () => {
		expect(fusionFilterOptions(pairs, { lead: "GPT-5.6" }).sidekicks).toEqual([
			"SWE-2.1 Medium",
		]);
		expect(
			fusionFilterOptions(pairs, { sidekick: "GPT-5.6 High" }).leads,
		).toEqual(["Claude Opus 5.5 Medium"]);
	});
});
