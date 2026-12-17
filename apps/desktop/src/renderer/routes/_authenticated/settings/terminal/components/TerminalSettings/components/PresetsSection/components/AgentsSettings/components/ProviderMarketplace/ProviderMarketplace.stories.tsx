import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { ProviderMarketplace } from "./ProviderMarketplace";

function provider(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
		id: "acme-agent",
		harness: "acme-agent",
		label: "Acme Agent",
		version: "1.2.0",
		description: "Chat with the Acme coding agent from its publisher.",
		publisher: "acme",
		capabilities: ["chat", "models", "resume", "tools"],
		access: ["workspace", "workspaceWrite", "process", "vendorNetwork"],
		binary: "acme",
		minVersion: "2.0.0",
		source: "installed",
		state: "ready",
		digest:
			"sha256:1111111111111111111111111111111111111111111111111111111111111111",
		...overrides,
	};
}

const meta = {
	component: ProviderMarketplace,
	args: {
		providers: [
			provider(),
			provider({
				id: "muse",
				harness: "muse",
				label: "Muse",
				publisher: "paradev",
				source: "builtin",
				description: "Built-in provider.",
			}),
			provider({
				id: "new-agent",
				harness: "new-agent",
				label: "New Unknown Agent",
				publisher: "community",
				source: "catalog",
				state: "available",
				version: "0.4.0",
				digest:
					"sha256:2222222222222222222222222222222222222222222222222222222222222222",
			}),
		],
		canManage: true,
		hostUrl: "http://127.0.0.1:43123",
		pendingKey: null,
		onManage: fn(),
		onRefresh: fn(),
		onPreviewCatalog: fn(async () => ({
			publisher: "acme",
			expiresAt: "2031-01-01T00:00:00.000Z",
			entries: [
				{
					id: "acme-agent",
					version: "1.4.0",
					digest:
						"sha256:4444444444444444444444444444444444444444444444444444444444444444",
					label: "Acme Agent",
				},
			],
		})),
		onStageProvider: fn(async (input: { id: string; digest: string }) => ({
			id: input.id,
			digest: input.digest,
		})),
	},
	decorators: [
		(Story) => (
			<div className="h-[800px] overflow-y-auto">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof ProviderMarketplace>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Typical: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByRole("heading", { name: "Chat Agent Marketplace" }),
		).toBeVisible();
		await expect(canvas.getByText("Acme Agent")).toBeVisible();
		await expect(canvas.getByText("New Unknown Agent")).toBeVisible();
		await expect(
			canvas.getByRole("heading", { name: "Available to install" }),
		).toBeVisible();
	},
};

export const InstallConsent: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.click(canvas.getByRole("button", { name: "Install" }));
		const body = within(document.body);
		await waitFor(() =>
			expect(body.getByText("Access this provider declares")).toBeVisible(),
		);
		const confirm = body.getByRole("button", { name: "Install" });
		await expect(confirm).toBeDisabled();
		await userEvent.click(body.getByRole("checkbox"));
		await userEvent.click(confirm);
		await expect(args.onManage).toHaveBeenCalledWith({
			id: "new-agent",
			action: "install",
			digest:
				"sha256:2222222222222222222222222222222222222222222222222222222222222222",
			expectedActiveDigest: null,
		});
	},
};

export const UpdateAvailable: Story = {
	args: {
		providers: [
			provider(),
			provider({
				source: "catalog",
				state: "available",
				version: "1.3.0",
				digest:
					"sha256:3333333333333333333333333333333333333333333333333333333333333333",
			}),
		],
	},
	play: async ({ canvasElement }) => {
		await expect(
			within(canvasElement).getByText("Update 1.3.0 available"),
		).toBeVisible();
	},
};

export const DisabledProvider: Story = {
	args: { providers: [provider({ state: "disabled" })] },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByRole("button", { name: "Enable" })).toBeVisible();
		await expect(
			canvas.getByText(/Existing chats stay readable/),
		).toBeVisible();
	},
};

export const ReadOnlyHost: Story = {
	args: { canManage: false },
	play: async ({ canvasElement }) => {
		await expect(
			within(canvasElement).getByText(
				/only the owner of this host can install/,
			),
		).toBeVisible();
	},
};

export const UnavailableLegacyFallback: Story = {
	args: {
		providers: [],
		unavailableMessage: "This host does not answer the provider API yet.",
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText(
				"Chat Agent Marketplace is not available on this host yet",
			),
		).toBeVisible();
		await expect(
			canvas.getByText(/Your existing agents still work/),
		).toBeVisible();
	},
};

export const StageFromCatalogThenRefresh: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.type(
			canvas.getByLabelText("Signed catalog address (HTTPS)"),
			"https://catalog.example.com/providers.json",
		);
		await userEvent.click(
			canvas.getByRole("button", { name: "Inspect catalog" }),
		);
		await waitFor(() =>
			expect(
				canvas.getByRole("button", {
					name: "Stage Acme Agent version 1.4.0",
				}),
			).toBeVisible(),
		);
		await userEvent.click(
			canvas.getByRole("button", { name: "Stage Acme Agent version 1.4.0" }),
		);
		await waitFor(() => expect(args.onRefresh).toHaveBeenCalled());
		await expect(canvas.getByText(/It is not active yet/)).toBeVisible();
	},
};

export const DisabledProviderWithStagedVersions: Story = {
	args: {
		providers: [
			provider({ state: "disabled" }),
			provider({
				source: "catalog",
				state: "available",
				version: "1.3.0",
				digest:
					"sha256:3333333333333333333333333333333333333333333333333333333333333333",
			}),
		],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText("Staged versions on this host"),
		).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: "Update to 1.3.0" }),
		).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Enable" })).toBeVisible();
	},
};

export const RemovedProviderWithStagedReinstall: Story = {
	args: {
		providers: [
			provider({ state: "unavailable" }),
			provider({
				source: "catalog",
				state: "available",
				version: "1.2.0",
				digest:
					"sha256:5555555555555555555555555555555555555555555555555555555555555555",
			}),
		],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByRole("heading", { name: "Available to install" }),
		).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Install" })).toBeVisible();
	},
};

export const RollbackShowsActualTarget: Story = {
	args: {
		providers: [
			provider({
				version: "2.0.0",
				digest:
					"sha256:2222222222222222222222222222222222222222222222222222222222222222",
			}),
			provider({
				source: "catalog",
				state: "available",
				version: "1.9.0",
				digest:
					"sha256:9999999999999999999999999999999999999999999999999999999999999999",
				publisher: "acme-legacy",
				access: ["workspace"],
			}),
		],
	},
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.click(
			canvas.getByRole("button", { name: "Roll back to 1.9.0" }),
		);
		const body = within(document.body);
		await waitFor(() => expect(body.getByText("Target version")).toBeVisible());
		await expect(body.getAllByText("acme-legacy").length).toBeGreaterThan(0);
		await expect(
			body.getByText(/actual version you will return to/),
		).toBeVisible();
		await userEvent.click(body.getByRole("checkbox"));
		await userEvent.click(body.getByRole("button", { name: "Roll back" }));
		await expect(args.onManage).toHaveBeenCalledWith({
			id: "acme-agent",
			action: "rollback",
			digest:
				"sha256:9999999999999999999999999999999999999999999999999999999999999999",
			expectedActiveDigest:
				"sha256:2222222222222222222222222222222222222222222222222222222222222222",
		});
	},
};

export const CliMissingInstalledProvider: Story = {
	args: {
		providers: [
			provider({
				state: "unavailable",
				detail:
					"acme was not found on this machine, so this provider cannot start yet. Install acme 2.0.0 or newer and refresh.",
			}),
		],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText(/was not found on this machine/),
		).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Remove" })).toBeVisible();
		await expect(canvas.queryByRole("button", { name: "Install" })).toBeNull();
		await expect(canvas.queryByRole("button", { name: "Enable" })).toBeNull();
	},
};

export const RemovedTombstoneWithoutStagedVersions: Story = {
	args: {
		providers: [provider({ state: "unavailable" })],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText("No providers on this host yet"),
		).toBeVisible();
		await expect(canvas.queryByRole("button", { name: "Remove" })).toBeNull();
	},
};

export const UnknownInstalledProvider: Story = {
	args: {
		providers: [
			provider({
				id: "totally-new-agent",
				harness: "totally-new-agent",
				label: "Totally New Agent",
				publisher: "someone-else",
			}),
		],
	},
	play: async ({ canvasElement }) => {
		await expect(
			within(canvasElement).getByText("Totally New Agent"),
		).toBeVisible();
	},
};
