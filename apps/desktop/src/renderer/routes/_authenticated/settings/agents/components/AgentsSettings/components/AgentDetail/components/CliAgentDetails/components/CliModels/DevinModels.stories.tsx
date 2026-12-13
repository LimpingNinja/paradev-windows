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
