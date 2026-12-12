import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { MuseModels } from "./MuseModels";

const meta = {
	component: MuseModels,
	args: { models: [], loading: false, onRetry: fn() },
	decorators: [
		(Story) => (
			<div className="max-w-xl p-6">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof MuseModels>;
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
