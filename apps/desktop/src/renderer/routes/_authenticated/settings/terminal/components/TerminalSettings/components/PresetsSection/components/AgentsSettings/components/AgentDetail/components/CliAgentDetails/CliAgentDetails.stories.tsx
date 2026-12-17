import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { expect, within } from "storybook/test";
import { CliAgentDetails } from "./CliAgentDetails";

const museProvider: ProviderDescriptor = {
	id: "muse",
	harness: "muse-msp",
	label: "Muse Code",
	binary: "muse",
	description: "Meta's terminal coding agent.",
	publisher: "paradev",
	version: "1.2.0",
	source: "installed",
	state: "ready",
	digest: "sha256:abc",
	access: ["usage"],
	capabilities: ["chat", "models", "quota"],
	models: [
		{ id: "muse-wonder-1", label: "Muse Wonder 1" },
		{ id: "muse-spark-1", label: "Muse Spark 1" },
	],
	efforts: [
		{ id: "medium", label: "Medium" },
		{ id: "high", label: "High" },
	],
	startModes: {
		modes: [
			{ id: "onRequest", label: "Default" },
			{ id: "allowAll", label: "Full access", fullAccess: true },
		],
		defaultModeId: "onRequest",
	},
	signInCommand: "muse login",
};

const meta = {
	component: CliAgentDetails,
	args: {
		hostUrl: null,
		agentId: "11111111-1111-4111-8111-111111111111",
		presetId: "muse",
		command: "muse",
		provider: museProvider,
		quotaAgent: "muse",
		quotaAliases: ["muse-msp", "muse"],
		showQuota: true,
		showModels: true,
	},
	decorators: [
		(Story) => (
			<div className="w-[680px] space-y-6">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof CliAgentDetails>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ReadyInstalledProvider: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByText("Models")).toBeVisible();
		await expect(canvas.getByText("Muse Wonder 1")).toBeVisible();
		await expect(canvas.getAllByText("Medium · High")).toHaveLength(2);
		await expect(canvas.getByText("Permissions")).toBeVisible();
		await expect(canvas.getByText("Full access")).toBeVisible();
	},
};

export const LegacyStaticModesOnly: Story = {
	args: {
		presetId: "claude",
		command: "claude",
		provider: null,
		quotaAgent: "claude",
		quotaAliases: [],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByText("Permissions")).toBeVisible();
		await expect(canvas.getByText("Ask for approval")).toBeVisible();
		await expect(canvas.getByText("Unavailable")).toBeVisible();
	},
};

export const ModelsHidden: Story = {
	args: { showModels: false },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByText("Permissions")).toBeVisible();
		await expect(canvas.queryByText("Models")).toBeNull();
	},
};
