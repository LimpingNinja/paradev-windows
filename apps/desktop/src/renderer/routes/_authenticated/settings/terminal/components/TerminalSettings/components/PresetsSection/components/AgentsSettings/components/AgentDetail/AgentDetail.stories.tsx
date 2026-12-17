import type { Meta, StoryObj } from "@storybook/react-vite";
import type { HostAgentConfig } from "@superset/host-service/settings";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import type { ContextType } from "react";
import { StoryElectronTrpcProvider } from "renderer/lib/storybook/StoryElectronTrpcProvider";
import { LocalHostServiceContext } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import { expect, fn, within } from "storybook/test";
import { AgentDetail } from "./AgentDetail";

const LOCAL_HOST = {
	machineId: "story-machine",
	activeHostUrl: null,
	activeOrganizationId: "story-organization",
	activeOrganizationName: "Acme",
	hostServiceStatus: "running",
	waitForHostReady: async () => null,
} satisfies ContextType<typeof LocalHostServiceContext>;

const config: HostAgentConfig = {
	id: "11111111-1111-4111-8111-111111111111",
	presetId: "muse",
	iconId: null,
	label: "Muse Code",
	command: "muse",
	args: [],
	promptTransport: "argv",
	promptArgs: [],
	resumeArgs: ["resume"],
	forkArgs: [],
	env: {},
	order: 0,
};

function descriptor(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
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
		models: [{ id: "muse-wonder-1", label: "Muse Wonder 1" }],
		efforts: [{ id: "high", label: "High" }],
		startModes: {
			modes: [{ id: "onRequest", label: "Default" }],
			defaultModeId: "onRequest",
		},
		signInCommand: "muse login",
		...overrides,
	};
}

const meta = {
	component: AgentDetail,
	args: {
		config,
		description: "Meta's terminal coding agent.",
		onChanged: fn(),
		onDeleted: fn(),
		providers: [descriptor()],
		providerSnapshotState: "loaded",
		onOpenMarketplace: fn(),
	},
	decorators: [
		(Story) => (
			<StoryElectronTrpcProvider
				answers={{ "settings.getAgentHooksDisabled": () => [] }}
			>
				<LocalHostServiceContext.Provider value={LOCAL_HOST}>
					<Story />
				</LocalHostServiceContext.Provider>
			</StoryElectronTrpcProvider>
		),
	],
} satisfies Meta<typeof AgentDetail>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ReadyProvider: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText("This provider is installed and ready on this host."),
		).toBeVisible();
		await expect(canvas.getByText("Models")).toBeVisible();
		await expect(canvas.getByText("Muse Wonder 1")).toBeVisible();
		await expect(canvas.getByText("Permissions")).toBeVisible();
	},
};

export const DisabledProvider: Story = {
	args: { providers: [descriptor({ state: "disabled" })] },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvasElement).toHaveTextContent(
			"This provider is disabled on this host.",
		);
		await expect(
			canvas.getByRole("button", { name: "Open Chat Agent Marketplace" }),
		).toBeVisible();
		await expect(canvas.queryByText("Models")).toBeNull();
		await expect(canvas.queryByText("Permissions")).toBeNull();
	},
};

export const StagedProvider: Story = {
	args: {
		providers: [descriptor({ source: "catalog", state: "available" })],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText("Staged, not installed yet"),
		).toBeVisible();
		await expect(canvas.queryByText("Models")).toBeNull();
		await expect(canvas.queryByText("Permissions")).toBeNull();
	},
};

export const RemovedProvider: Story = {
	args: {
		providers: [descriptor({ state: "unavailable", detail: undefined })],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText("Provider not installed on this host"),
		).toBeVisible();
		await expect(canvas.queryByText("Models")).toBeNull();
		await expect(canvas.queryByText("Permissions")).toBeNull();
	},
};

export const LegacyHostProbe: Story = {
	args: { providers: [], providerSnapshotState: "legacy" },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.queryByText("Terminal agent")).toBeNull();
		await expect(
			canvas.queryByText("Provider not installed on this host"),
		).toBeNull();
		await expect(canvas.queryByText("Models")).toBeNull();
	},
};
