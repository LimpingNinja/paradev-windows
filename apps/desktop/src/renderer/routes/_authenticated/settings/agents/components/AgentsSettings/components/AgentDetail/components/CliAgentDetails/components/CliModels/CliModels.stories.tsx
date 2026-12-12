import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { CliModels } from "./CliModels";

const meta = {
	component: CliModels,
	args: { models: [], loading: false, onRetry: fn() },
	decorators: [
		(Story) => (
			<div className="max-w-xl p-6">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof CliModels>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Reported: Story = {
	args: {
		defaultModelId: "wonder",
		models: [
			{
				id: "wonder",
				label: "Wonder",
				efforts: [
					{ id: "low", label: "Low" },
					{ id: "high", label: "High" },
				],
			},
			{ id: "muse-spark-1.3", label: "Muse Spark 1.3" },
		],
	},
};
export const Loading: Story = { args: { loading: true } };
export const Unavailable: Story = {};

export const Devin: Story = {
	args: {
		defaultModelId: "swe-2-1-medium",
		defaultEffort: "High",
		models: [
			"Adaptive",
			"Claude Sonnet 4.6",
			"Claude Opus 4.7",
			"GPT-5.4",
			"GPT-5.5",
			"Gemini 3.1 Pro",
			"Gemini 3 Flash",
			"SWE-1.6",
		]
			.map((label) => ({ label, id: label.toLowerCase().replaceAll(" ", "-") }))
			.concat([{ id: "swe-2-1-medium", label: "SWE-2.1 Medium" }]),
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.type(canvas.getByRole("searchbox"), "swe-2-1");
		await expect(canvas.getAllByRole("listitem")).toHaveLength(1);
		await expect(canvas.getByText(/Default · High/)).toBeVisible();
	},
};
