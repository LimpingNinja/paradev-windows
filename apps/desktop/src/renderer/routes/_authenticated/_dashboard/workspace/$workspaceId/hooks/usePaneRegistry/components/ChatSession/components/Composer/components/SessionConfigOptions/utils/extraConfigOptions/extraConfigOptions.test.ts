import { expect, test } from "bun:test";
import {
	configRevision,
	extraConfigOptions,
	parseConfigOptions,
} from "./extraConfigOptions";

const builtIns = [
	{
		id: "model",
		category: "model",
		label: "Model",
		currentValue: "a",
		options: [{ id: "a", label: "A" }],
	},
	{
		id: "thought_level",
		category: "thought_level",
		label: "Reasoning effort",
		currentValue: "high",
		options: [{ id: "high", label: "High" }],
	},
	{
		id: "mode",
		category: "mode",
		label: "Permission",
		currentValue: "ask",
		options: [{ id: "ask", label: "Ask" }],
	},
	{
		id: "fast",
		label: "Fast",
		currentValue: "off",
		options: [
			{ id: "on", label: "On" },
			{ id: "off", label: "Off" },
		],
	},
	{
		id: "fast-mode",
		category: "fast",
		label: "Fast",
		currentValue: "off",
		options: [
			{ id: "on", label: "On" },
			{ id: "off", label: "Off" },
		],
	},
];

const dynamic = {
	id: "acme-review-depth",
	category: "review",
	label: "Review depth",
	currentValue: "deep",
	options: [
		{ id: "quick", label: "Quick" },
		{ id: "deep", label: "Deep", description: "Checks linked files" },
	],
};

test("keeps only provider-defined options the built-in controls do not render", () => {
	expect(extraConfigOptions([...builtIns, dynamic]).map((o) => o.id)).toEqual([
		"acme-review-depth",
	]);
});

test("trait toggles stay with the model picker and multi-choice thinking stays generic", () => {
	const thinkingToggle = {
		id: "thinking",
		label: "Thinking",
		currentValue: "off",
		options: [
			{ id: "on", label: "On" },
			{ id: "off", label: "Off" },
		],
	};
	const thinkingLevels = {
		id: "thinking",
		label: "Thinking",
		currentValue: "deep",
		options: [
			{ id: "quick", label: "Quick" },
			{ id: "deep", label: "Deep" },
		],
	};
	expect(extraConfigOptions([thinkingToggle])).toEqual([]);
	expect(extraConfigOptions([thinkingLevels]).map((o) => o.id)).toEqual([
		"thinking",
	]);
});

test("both fast aliases stay out of the generic pills while other options remain", () => {
	const fastMode = {
		id: "fast-mode",
		category: "model_config",
		label: "Fast mode",
		currentValue: "off",
		options: [
			{ id: "on", label: "On" },
			{ id: "off", label: "Off" },
		],
	};
	const fastModeChoices = {
		id: "fast-mode",
		label: "Fast mode",
		currentValue: "low",
		options: [
			{ id: "low", label: "Low" },
			{ id: "high", label: "High" },
		],
	};
	expect(
		extraConfigOptions([fastMode, dynamic]).map((o) => o.id),
	).toEqual(["acme-review-depth"]);
	expect(extraConfigOptions([fastModeChoices]).map((o) => o.id)).toEqual([
		"fast-mode",
	]);
});

test("drops invalid and empty options and keeps the first of a duplicate id", () => {
	expect(
		extraConfigOptions([
			{ id: "", label: "Bad", options: [{ id: "x", label: "X" }] },
			{ label: "No id", options: [{ id: "x", label: "X" }] },
			{ id: "empty", label: "Empty", options: [] },
			dynamic,
			{ ...dynamic, label: "Duplicate" },
			null,
			"nope",
		]).map((o) => o.label),
	).toEqual(["Review depth"]);
	expect(parseConfigOptions([dynamic])).toHaveLength(1);
});

test("revision changes when a confirmed value or a linked choice list changes", () => {
	const before = [dynamic];
	const confirmed = [{ ...dynamic, currentValue: "quick" }];
	const linked = [
		dynamic,
		{
			id: "acme-sidekick",
			category: "review",
			label: "Sidekick",
			currentValue: "swe",
			options: [{ id: "swe", label: "SWE" }],
		},
	];
	const linkedChanged = [
		dynamic,
		{
			...linked[1],
			options: [{ id: "gpt", label: "GPT" }],
		},
	];
	expect(configRevision(before)).not.toBe(configRevision(confirmed));
	expect(configRevision(linked)).not.toBe(configRevision(linkedChanged));
	expect(
		extraConfigOptions(linkedChanged)[1]?.options.map((o) => o.id),
	).toEqual(["gpt"]);
});
