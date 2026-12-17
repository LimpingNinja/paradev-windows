import { expect, test } from "bun:test";
import {
	historyAgentColor,
	historyAgentLabel,
	historyAgentsInBuckets,
	historyChartConfig,
	historySeriesKey,
} from "./historyAgents";

const descriptors = [
	{
		id: "example.studio",
		harness: "example-studio",
		label: "Example Studio",
	},
];

test("known agents keep their fixed label and color", () => {
	expect(historyAgentLabel("claude", descriptors)).toBe("Claude Code");
	expect(historyAgentColor("claude")).toBe("#d06a48");
});

test("a provider descriptor names an unknown agent", () => {
	expect(historyAgentLabel("example.studio", descriptors)).toBe(
		"Example Studio",
	);
	expect(historyAgentLabel("example-studio", descriptors)).toBe(
		"Example Studio",
	);
});

test("an undescribed agent falls back to its id and a stable color", () => {
	expect(historyAgentLabel("gone.studio", descriptors)).toBe("gone.studio");
	expect(historyAgentColor("gone.studio")).toBe(
		historyAgentColor("gone.studio"),
	);
	expect(historyAgentColor("gone.studio")).toMatch(/^hsl\(\d+ 52% 50%\)$/);
	expect(historyAgentColor("other.studio")).not.toBe(
		historyAgentColor("gone.studio"),
	);
});

test("series keys are flat and collision-free for dotted ids", () => {
	expect(historySeriesKey("claude")).toBe("claude");
	expect(historySeriesKey("example.studio")).not.toContain(".");
	expect(historySeriesKey("example.studio")).not.toBe(
		historySeriesKey("example_studio"),
	);
});

test("buckets list known agents in fixed order, then unknown by id", () => {
	const buckets = [
		{ agents: { "zeta.studio": {}, codex: {} } },
		{ agents: { "alpha.studio": {}, claude: {} } },
	];
	expect(historyAgentsInBuckets(buckets)).toEqual([
		"claude",
		"codex",
		"alpha.studio",
		"zeta.studio",
	]);
	expect(historyAgentsInBuckets(null)).toEqual([]);
});

test("chart config carries dynamic agents under their series keys", () => {
	const config = historyChartConfig(["example.studio"], descriptors);
	const key = historySeriesKey("example.studio");
	expect(config[key]?.label).toBe("Example Studio");
	expect(config[key]?.color).toBe(historyAgentColor("example.studio"));
	expect(config.claude?.label).toBe("Claude Code");
});
