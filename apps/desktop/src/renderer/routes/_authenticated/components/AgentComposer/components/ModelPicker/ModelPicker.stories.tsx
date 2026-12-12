import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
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
			{
				id: "speed",
				category: "model_config",
				label: "Speed",
				currentValue: "standard",
				options: [
					{ id: "standard", label: "Standard" },
					{ id: "ultrafast", label: "Ultrafast" },
				],
			},
		],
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

export const DevinFusionPairs: Story = {
	args: {
		configOptions: [
			{
				id: "model",
				category: "model",
				label: "Model",
				currentValue: "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
				options: [
					{
						id: "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
						label: "Fusion (Claude Opus 5.5 Medium + SWE-2.1 Medium)",
					},
					{
						id: "fusion-claude-opus-5-5-medium-sidekick-gpt-5-6-high",
						label: "Fusion (Claude Opus 5.5 Medium + GPT-5.6 High)",
					},
					{
						id: "fusion-gpt-5-6-sidekick-swe-2-1-medium",
						label: "Fusion (GPT-5.6 + SWE-2.1 Medium)",
					},
					{
						id: "fusion-gpt-5-6-sidekick-gpt-6-1-terra-high",
						label: "Fusion (GPT-5.6 + GPT-6.1 Terra High Thinking)",
					},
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
		await expect(args.onSelect).toHaveBeenCalledWith(
			"model",
			"fusion-gpt-5-6-sidekick-swe-2-1-medium",
		);
	},
};

export const DevinSpeed: Story = {
	play: async ({ canvasElement, args }) => {
		const page = within(canvasElement.ownerDocument.body);
		await userEvent.click(await page.findByRole("menuitem", { name: /Speed/ }));
		await userEvent.click(
			await page.findByRole("menuitem", { name: "Ultrafast" }),
		);
		await expect(args.onSelect).toHaveBeenCalledWith("speed", "ultrafast");
	},
};
