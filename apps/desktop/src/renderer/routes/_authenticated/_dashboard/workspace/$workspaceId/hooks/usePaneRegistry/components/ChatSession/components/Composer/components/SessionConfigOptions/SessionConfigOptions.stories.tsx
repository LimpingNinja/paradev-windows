import type { Meta, StoryObj } from "@storybook/react-vite";
import type { SessionConfigOption } from "@superset/chat/protocol";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { SessionConfigOptions } from "./SessionConfigOptions";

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

const meta = {
	component: SessionConfigOptions,
	decorators: [
		(Story) => (
			<div className="flex h-72 w-96 items-end justify-end gap-1 p-4">
				<Story />
			</div>
		),
	],
	args: {
		configOptions: [dynamic],
		onSetConfigOption: fn(),
	},
} satisfies Meta<typeof SessionConfigOptions>;

export default meta;
type Story = StoryObj<typeof meta>;

export const DynamicOption: Story = {
	play: async ({ args, canvasElement }) => {
		const page = within(canvasElement.ownerDocument.body);
		await userEvent.click(
			await page.findByRole("button", { name: "Review depth: Deep" }),
		);
		await userEvent.click(await page.findByRole("menuitem", { name: /Quick/ }));
		await expect(args.onSetConfigOption).toHaveBeenCalledWith(
			"acme-review-depth",
			"quick",
		);
	},
};

function ConfirmingOptions() {
	const [options, setOptions] = useState<SessionConfigOption[]>([
		{
			id: "acme-lead",
			category: "pairing",
			label: "Lead",
			currentValue: "opus",
			options: [
				{ id: "opus", label: "Opus" },
				{ id: "gpt", label: "GPT" },
			],
		},
		{
			id: "acme-sidekick",
			category: "pairing",
			label: "Sidekick",
			currentValue: "swe",
			options: [{ id: "swe", label: "SWE" }],
		},
	]);
	return (
		<SessionConfigOptions
			configOptions={options}
			onSetConfigOption={(configId, value) => {
				setOptions((current) =>
					current.map((option) => {
						if (option.id === configId)
							return { ...option, currentValue: value };
						if (option.id === "acme-sidekick" && value === "gpt")
							return {
								...option,
								currentValue: "terra",
								options: [
									{ id: "terra", label: "Terra" },
									{ id: "swe", label: "SWE" },
								],
							};
						return option;
					}),
				);
			}}
		/>
	);
}

export const LinkedSelectors: Story = {
	render: () => <ConfirmingOptions />,
	play: async ({ canvasElement }) => {
		const page = within(canvasElement.ownerDocument.body);
		await userEvent.click(
			await page.findByRole("button", { name: "Lead: Opus" }),
		);
		await userEvent.click(await page.findByRole("menuitem", { name: "GPT" }));
		await waitFor(() =>
			expect(page.getByRole("button", { name: "Lead: GPT" })).toBeVisible(),
		);
		await expect(
			page.getByRole("button", { name: "Sidekick: Terra" }),
		).toBeVisible();
	},
};

export const Refused: Story = {
	args: {
		configOptions: [dynamic],
		onSetConfigOption: fn(() => false),
	},
	play: async ({ canvasElement }) => {
		const page = within(canvasElement.ownerDocument.body);
		await userEvent.click(
			await page.findByRole("button", { name: "Review depth: Deep" }),
		);
		await userEvent.click(await page.findByRole("menuitem", { name: /Quick/ }));
		await expect(await page.findByRole("alert")).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Review depth: Deep" }),
		).toBeVisible();
	},
};

export const BuiltInOnlyHidden: Story = {
	args: {
		configOptions: [
			{
				id: "model",
				category: "model",
				label: "Model",
				currentValue: "a",
				options: [{ id: "a", label: "A" }],
			},
		],
		onSetConfigOption: fn(),
	},
};
