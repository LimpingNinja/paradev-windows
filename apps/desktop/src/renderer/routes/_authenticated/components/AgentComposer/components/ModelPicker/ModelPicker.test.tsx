import { afterEach, expect, test } from "bun:test";
import type { SessionConfigOption } from "@superset/chat/protocol";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ModelPicker } from "./ModelPicker";

afterEach(cleanup);

const model: SessionConfigOption = {
	id: "model",
	category: "model",
	label: "Model",
	currentValue: "a",
	options: [
		{ id: "a", label: "Model A" },
		{ id: "b", label: "Model B" },
	],
};

const generic = (id: string, label: string): SessionConfigOption => ({
	id,
	label,
	currentValue: "x",
	options: [
		{ id: "x", label: "X" },
		{ id: "y", label: "Y" },
	],
});

const picker = (configOptions: SessionConfigOption[]) => (
	<ModelPicker
		configOptions={configOptions}
		onOpenChange={() => {}}
		onSelect={() => {}}
		open
	/>
);

test("generic tone and depth options are not rows in the model picker", () => {
	render(picker([model, generic("tone", "Tone"), generic("depth", "Depth")]));
	expect(screen.queryByText("Tone")).toBeNull();
	expect(screen.queryByText("Depth")).toBeNull();
});

const effort: SessionConfigOption = {
	id: "thought_level",
	category: "thought_level",
	label: "Reasoning effort",
	currentValue: "high",
	options: [
		{ id: "medium", label: "Medium" },
		{ id: "high", label: "High" },
	],
};

const traitToggle = (
	id: string,
	label: string,
	currentValue = "off",
	category?: string,
): SessionConfigOption => ({
	id,
	...(category ? { category } : {}),
	label,
	currentValue,
	options: [
		{ id: "on", label: "On" },
		{ id: "off", label: "Off" },
	],
});

const recordingPicker = (
	configOptions: SessionConfigOption[],
	calls: [string, string][],
) => (
	<ModelPicker
		configOptions={configOptions}
		onOpenChange={() => {}}
		onSelect={(configId, value) => {
			calls.push([configId, value]);
		}}
		open
	/>
);

test("the picker hides when only generic options exist", () => {
	const { container } = render(picker([generic("tone", "Tone")]));
	expect(container.firstChild).toBeNull();
});

test("fast and thinking toggles without effort stay as rows", () => {
	const toggle = (id: string, label: string): SessionConfigOption => ({
		id,
		label,
		currentValue: "off",
		options: [
			{ id: "on", label: "On" },
			{ id: "off", label: "Off" },
		],
	});
	render(
		picker([model, toggle("fast", "Fast"), toggle("thinking", "Thinking")]),
	);
	expect(screen.queryByText("Fast")).not.toBeNull();
	expect(screen.queryByText("Thinking")).not.toBeNull();
});

test("the Codex fast-mode toggle stays as a row without effort", () => {
	render(
		picker([model, traitToggle("fast-mode", "Fast mode", "off", "model_config")]),
	);
	expect(screen.getAllByText("Fast mode")).toHaveLength(1);
});

test("both fast aliases show one row without effort", () => {
	render(
		picker([
			model,
			traitToggle("fast-mode", "Fast mode"),
			traitToggle("fast", "Fast mode"),
		]),
	);
	expect(screen.getAllByText("Fast mode")).toHaveLength(1);
});

test("the Codex fast-mode toggle in the effort card sends its original id", () => {
	const calls: [string, string][] = [];
	render(
		recordingPicker(
			[model, effort, traitToggle("fast-mode", "Fast mode", "off", "model_config")],
			calls,
		),
	);
	const button = screen.getByRole("button", { name: "Fast" });
	expect(button.getAttribute("aria-pressed")).toBe("false");
	fireEvent.click(button);
	expect(calls).toEqual([["fast-mode", "on"]]);
});

test("the fast toggle in the effort card still sends the fast id", () => {
	const calls: [string, string][] = [];
	render(recordingPicker([model, effort, traitToggle("fast", "Fast")], calls));
	fireEvent.click(screen.getByRole("button", { name: "Fast" }));
	expect(calls).toEqual([["fast", "on"]]);
});

test("both fast aliases show one toggle in the effort card", () => {
	const calls: [string, string][] = [];
	render(
		recordingPicker(
			[
				model,
				effort,
				traitToggle("fast-mode", "Fast mode"),
				traitToggle("fast", "Fast mode"),
			],
			calls,
		),
	);
	expect(screen.getAllByRole("button", { name: "Fast" })).toHaveLength(1);
	fireEvent.click(screen.getByRole("button", { name: "Fast" }));
	expect(calls).toEqual([["fast-mode", "on"]]);
});

test("a fast-mode option that is on shows the fast indicator", () => {
	const { container } = render(
		picker([
			model,
			effort,
			traitToggle("fast-mode", "Fast mode", "on", "model_config"),
		]),
	);
	expect(
		screen.getByRole("button", { name: "Fast" }).getAttribute("aria-pressed"),
	).toBe("true");
	expect(container.querySelector('[data-slot="fast-indicator"]')).not.toBeNull();
});

test("a fast-mode choice list is not a picker row", () => {
	render(
		picker([
			model,
			{
				id: "fast-mode",
				label: "Fast mode",
				currentValue: "low",
				options: [
					{ id: "low", label: "Low" },
					{ id: "high", label: "High" },
				],
			},
		]),
	);
	expect(screen.queryByText("Fast mode")).toBeNull();
});
