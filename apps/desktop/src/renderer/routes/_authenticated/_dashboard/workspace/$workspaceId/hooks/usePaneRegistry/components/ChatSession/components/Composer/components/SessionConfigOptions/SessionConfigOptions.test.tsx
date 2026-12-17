import { afterEach, expect, test } from "bun:test";
import type { SessionConfigOption } from "@superset/chat/protocol";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { SessionConfigOptions } from "./SessionConfigOptions";

afterEach(cleanup);

const dynamic: SessionConfigOption = {
	id: "acme-review-depth",
	category: "review",
	label: "Review depth",
	currentValue: "deep",
	options: [
		{ id: "quick", label: "Quick" },
		{ id: "deep", label: "Deep", description: "Checks linked files" },
	],
};

const builtIn: SessionConfigOption = {
	id: "model",
	category: "model",
	label: "Model",
	currentValue: "a",
	options: [{ id: "a", label: "A" }],
};

const openMenu = (label: RegExp) => {
	const trigger = screen.getByRole("button", { name: label });
	act(() => {
		fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
		fireEvent.pointerUp(trigger, { button: 0 });
		fireEvent.click(trigger);
	});
};

test("hides when unsupported, empty, or only built-in options exist", () => {
	const { container, rerender } = render(
		<SessionConfigOptions configOptions={[dynamic]} />,
	);
	expect(container.firstChild).toBeNull();
	rerender(
		<SessionConfigOptions
			configOptions={[dynamic]}
			onSetConfigOption={() => {}}
		/>,
	);
	expect(screen.getByRole("button", { name: /Review depth/ })).not.toBeNull();
	rerender(
		<SessionConfigOptions
			configOptions={[builtIn]}
			onSetConfigOption={() => {}}
		/>,
	);
	expect(container.firstChild).toBeNull();
	rerender(
		<SessionConfigOptions configOptions={[]} onSetConfigOption={() => {}} />,
	);
	expect(container.firstChild).toBeNull();
});

test("shows choice labels and the confirmed selected value in an accessible menu", async () => {
	render(
		<SessionConfigOptions
			configOptions={[dynamic]}
			onSetConfigOption={() => {}}
		/>,
	);
	const trigger = screen.getByRole("button", {
		name: "Review depth: Deep",
	});
	expect(trigger.getAttribute("aria-label")).toBe("Review depth: Deep");
	openMenu(/Review depth/);
	expect(await screen.findByText("Quick")).not.toBeNull();
	expect(screen.getByText("Checks linked files")).not.toBeNull();
	const selected = screen
		.getAllByRole("menuitem")
		.find((item) => item.textContent?.includes("Deep"));
	expect(selected?.getAttribute("aria-current")).toBe("true");
});

test("a pick is pending until the provider confirms it in a new revision", async () => {
	const calls: [string, string][] = [];
	const view = render(
		<SessionConfigOptions
			configOptions={[dynamic]}
			onSetConfigOption={(id, value) => {
				calls.push([id, value]);
			}}
		/>,
	);
	openMenu(/Review depth/);
	act(() => {
		fireEvent.click(screen.getByText("Quick"));
	});
	expect(calls).toEqual([["acme-review-depth", "quick"]]);
	const trigger = screen.getByRole("button", { name: /Review depth/ });
	expect(trigger.getAttribute("aria-busy")).toBe("true");
	expect(trigger.getAttribute("data-pending-value")).toBe("quick");
	view.rerender(
		<SessionConfigOptions
			configOptions={[{ ...dynamic, currentValue: "quick" }]}
			onSetConfigOption={() => {}}
		/>,
	);
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Review depth: Quick" }),
		).not.toBeNull(),
	);
	expect(
		screen
			.getByRole("button", { name: "Review depth: Quick" })
			.getAttribute("aria-busy"),
	).toBeNull();
});

test("a refused pick shows an error and keeps the confirmed value", async () => {
	render(
		<SessionConfigOptions
			configOptions={[dynamic]}
			onSetConfigOption={() => false}
		/>,
	);
	openMenu(/Review depth/);
	act(() => {
		fireEvent.click(screen.getByText("Quick"));
	});
	expect(await screen.findByRole("alert")).not.toBeNull();
	expect(
		screen.getByRole("button", { name: "Review depth: Deep" }),
	).not.toBeNull();
});

test("a throwing pick shows an error and keeps the confirmed value", async () => {
	render(
		<SessionConfigOptions
			configOptions={[dynamic]}
			onSetConfigOption={() => Promise.reject(new Error("no"))}
		/>,
	);
	openMenu(/Review depth/);
	act(() => {
		fireEvent.click(screen.getByText("Quick"));
	});
	expect(await screen.findByRole("alert")).not.toBeNull();
	expect(
		screen.getByRole("button", { name: "Review depth: Deep" }),
	).not.toBeNull();
});

test("linked selectors render the provider's replacement choices and value", async () => {
	const lead: SessionConfigOption = {
		id: "acme-lead",
		category: "pairing",
		label: "Lead",
		currentValue: "opus",
		options: [
			{ id: "opus", label: "Opus" },
			{ id: "gpt", label: "GPT" },
		],
	};
	const sidekick: SessionConfigOption = {
		id: "acme-sidekick",
		category: "pairing",
		label: "Sidekick",
		currentValue: "swe",
		options: [{ id: "swe", label: "SWE" }],
	};
	const view = render(
		<SessionConfigOptions
			configOptions={[lead, sidekick]}
			onSetConfigOption={() => {}}
		/>,
	);
	view.rerender(
		<SessionConfigOptions
			configOptions={[
				{ ...lead, currentValue: "gpt" },
				{
					...sidekick,
					currentValue: "terra",
					options: [
						{ id: "terra", label: "Terra" },
						{ id: "swe", label: "SWE" },
					],
				},
			]}
			onSetConfigOption={() => {}}
		/>,
	);
	expect(screen.getByRole("button", { name: "Lead: GPT" })).not.toBeNull();
	expect(
		screen.getByRole("button", { name: "Sidekick: Terra" }),
	).not.toBeNull();
	openMenu(/Sidekick/);
	expect(await screen.findByRole("menuitem", { name: /Terra/ })).not.toBeNull();
});
