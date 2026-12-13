import { expect, test } from "bun:test";
import type { SessionConfigOption } from "@superset/chat/protocol";
import { fastOption, thinkingOption } from "./toggleOption";

const toggle = (id: string, category?: string): SessionConfigOption => ({
	id,
	...(category ? { category } : {}),
	label: id === "fast-mode" ? "Fast mode" : "Fast",
	currentValue: "off",
	options: [
		{ id: "on", label: "On" },
		{ id: "off", label: "Off" },
	],
});

test("fastOption finds the fast alias", () => {
	const fast = toggle("fast");
	expect(fastOption([fast])?.id).toBe("fast");
});

test("fastOption finds the Codex fast-mode alias and keeps its id", () => {
	const fastMode = toggle("fast-mode", "model_config");
	expect(fastOption([fastMode])).toBe(fastMode);
	expect(fastOption([fastMode])?.id).toBe("fast-mode");
});

test("fastOption returns one option when both aliases are present", () => {
	const fast = toggle("fast");
	const fastMode = toggle("fast-mode");
	expect(fastOption([fast, fastMode])).toBe(fast);
	expect(fastOption([fastMode, fast])).toBe(fastMode);
});

test("fastOption ignores toggles and choices that are not fast", () => {
	const turbo = toggle("turbo");
	const speedByCategory = toggle("speed", "fast");
	const fastModeChoices: SessionConfigOption = {
		id: "fast-mode",
		label: "Fast mode",
		currentValue: "low",
		options: [
			{ id: "low", label: "Low" },
			{ id: "high", label: "High" },
		],
	};
	expect(fastOption([turbo, speedByCategory, fastModeChoices])).toBeUndefined();
});

test("thinkingOption still finds the thinking toggle", () => {
	const thinking: SessionConfigOption = {
		id: "thinking",
		label: "Thinking",
		currentValue: "off",
		options: [
			{ id: "on", label: "On" },
			{ id: "off", label: "Off" },
		],
	};
	expect(thinkingOption([thinking])).toBe(thinking);
	expect(thinkingOption([toggle("fast-mode")])).toBeUndefined();
});
