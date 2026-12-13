import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { ModelPicker } from "./ModelPicker";

const meta = {
	component: ModelPicker,
	args: {
		open: true,
		onSelect: fn(),
		onOpenChange: fn(),
		configOptions: [
			{
				id: "model",
				category: "model",
				label: "Model",
				currentValue: "swe-2-1-medium",
				options: [
					{ id: "swe-2-1-medium", label: "SWE-2.1" },
					{ id: "adaptive", label: "Adaptive" },
				],
			},
			{
				id: "thought_level",
				category: "thought_level",
				label: "Reasoning effort",
				currentValue: "xhigh",
				options: [
					{ id: "medium", label: "Medium" },
					{ id: "high", label: "High" },
					{ id: "xhigh", label: "XHigh" },
				],
			},
		],
		agentSwitcher: {
			currentPresetId: "acme",
			agents: [
				{
					presetId: "acme",
					label: "Acme",
					models: [
						{
							id: "pair-a",
							label: "Pair A",
							facets: [
								{ role: "Lead", value: "Claude Opus 5.5 Medium" },
								{ role: "Sidekick", value: "SWE-2.1 Medium" },
							],
						},
						{
							id: "pair-b",
							label: "Pair B",
							facets: [
								{ role: "Lead", value: "Claude Opus 5.5 Medium" },
								{ role: "Sidekick", value: "GPT-5.6 High" },
							],
						},
						{
							id: "pair-c",
							label: "Pair C",
							facets: [
								{ role: "Lead", value: "GPT-5.6" },
								{ role: "Sidekick", value: "SWE-2.1 Medium" },
							],
						},
						{
							id: "pair-d",
							label: "Pair D",
							facets: [
								{ role: "Lead", value: "GPT-5.6" },
								{ role: "Sidekick", value: "GPT-6.1 Terra High Thinking" },
							],
						},
						{ id: "swe-2-1-medium", label: "SWE-2.1" },
					],
				},
			],
			onSwitch: fn(),
		},
	},
	decorators: [
		(Story) => (
			<div className="flex h-[560px] items-end p-4">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof ModelPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const FacetPairs: Story = {
	args: {
		configOptions: [
			{
				id: "model",
				category: "model",
				label: "Model",
				currentValue: "pair-a",
				options: [
					{ id: "pair-a", label: "Pair A" },
					{ id: "pair-b", label: "Pair B" },
					{ id: "pair-c", label: "Pair C" },
					{ id: "pair-d", label: "Pair D" },
					{ id: "swe-2-1-medium", label: "SWE-2.1" },
				],
			},
		],
	},
	play: async ({ canvasElement, args }) => {
		const page = within(canvasElement.ownerDocument.body);
		const checkPairLayout = async (count: number) => {
			const pairs = await page.findAllByRole("menuitem", { name: /\+/ });
			await expect(pairs).toHaveLength(count);
			for (const pair of pairs) {
				const row = pair.getBoundingClientRect();
				const sidekick = within(pair).getByText(/^\+ /).getBoundingClientRect();
				await expect(sidekick.bottom).toBeLessThanOrEqual(row.bottom);
			}
		};
		await checkPairLayout(4);
		await userEvent.click(await page.findByRole("button", { name: "GPT-5.6" }));
		await checkPairLayout(2);
		await userEvent.click(
			await page.findByRole("menuitem", { name: /SWE-2\.1 Medium/ }),
		);
		await expect(args.onSelect).toHaveBeenCalledWith("model", "pair-c");
	},
};

const fastModeToggle = {
	id: "fast-mode",
	category: "model_config",
	label: "Fast mode",
	currentValue: "off",
	options: [
		{ id: "on", label: "On" },
		{ id: "off", label: "Off" },
	],
};

const pickerModel = {
	id: "model",
	category: "model",
	label: "Model",
	currentValue: "gpt-5.6",
	options: [
		{ id: "gpt-5.6", label: "GPT-5.6" },
		{ id: "gpt-5.6-mini", label: "GPT-5.6 Mini" },
	],
};

export const CodexFastModeWithEffort: Story = {
	args: {
		configOptions: [
			pickerModel,
			{
				id: "thought_level",
				category: "thought_level",
				label: "Reasoning effort",
				currentValue: "high",
				options: [
					{ id: "medium", label: "Medium" },
					{ id: "high", label: "High" },
				],
			},
			fastModeToggle,
		],
	},
	play: async ({ canvasElement, args }) => {
		const page = within(canvasElement.ownerDocument.body);
		const fastButtons = await page.findAllByRole("button", { name: "Fast" });
		await expect(fastButtons).toHaveLength(1);
		await expect(fastButtons[0]).toHaveAttribute("aria-pressed", "false");
		await userEvent.click(fastButtons[0] as HTMLElement);
		await expect(args.onSelect).toHaveBeenCalledWith("fast-mode", "on");
	},
};

export const CodexFastModeWithoutEffort: Story = {
	args: {
		configOptions: [pickerModel, fastModeToggle],
	},
	play: async ({ canvasElement, args }) => {
		const page = within(canvasElement.ownerDocument.body);
		const row = await page.findByRole("menuitem", { name: /Fast mode/ });
		await userEvent.hover(row);
		await userEvent.click(row);
		const on = await page.findByRole("menuitem", { name: /^On/ });
		await userEvent.click(on);
		await expect(args.onSelect).toHaveBeenCalledWith("fast-mode", "on");
	},
};

export const UnknownProviderFacetPairs: Story = {
	args: {
		configOptions: [
			{
				id: "model",
				category: "model",
				label: "Model",
				currentValue: "acme-combo-1",
				options: [
					{ id: "acme-combo-1", label: "Combo 1" },
					{ id: "acme-combo-2", label: "Combo 2" },
				],
			},
		],
		agentSwitcher: {
			currentPresetId: "acme",
			agents: [
				{
					presetId: "acme",
					label: "Acme",
					models: [
						{
							id: "acme-combo-1",
							label: "Combo 1",
							facets: [
								{ role: "Primary", value: "Acme-1" },
								{ role: "Reviewer", value: "Helper-2" },
							],
						},
						{
							id: "acme-combo-2",
							label: "Combo 2",
							facets: [
								{ role: "Primary", value: "Acme-1" },
								{ role: "Reviewer", value: "Helper-3" },
							],
						},
					],
				},
			],
			onSwitch: fn(),
		},
	},
	play: async ({ canvasElement }) => {
		const page = within(canvasElement.ownerDocument.body);
		await waitFor(() =>
			expect(page.getByRole("button", { name: "Helper-3" })).toBeVisible(),
		);
		await userEvent.click(page.getByRole("button", { name: "Helper-3" }));
		await waitFor(() =>
			expect(page.getByRole("menuitem", { name: /Helper-3/ })).toBeVisible(),
		);
	},
};
