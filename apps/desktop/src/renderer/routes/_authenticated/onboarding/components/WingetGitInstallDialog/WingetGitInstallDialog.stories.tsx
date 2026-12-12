import type { Meta, StoryObj } from "@storybook/react-vite";
import { StoryElectronTrpcProvider } from "renderer/lib/storybook/StoryElectronTrpcProvider";
import { expect, fn, waitFor, within } from "storybook/test";
import { WingetGitInstallDialog } from "./WingetGitInstallDialog";

const meta = {
	component: WingetGitInstallDialog,
	args: { open: true, onOpenChange: fn() },
} satisfies Meta<typeof WingetGitInstallDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Installing: Story = {
	decorators: [
		(Story) => (
			<StoryElectronTrpcProvider
				answers={{
					"system.installGit": () => ({
						stage: "installing",
						untimed: true,
					}),
				}}
			>
				<Story />
			</StoryElectronTrpcProvider>
		),
	],
	play: async () => {
		const dialog = await within(document.body).findByRole("dialog");
		await waitFor(() =>
			expect(
				within(dialog).getByRole("heading", { name: "Install Git" }),
			).toBeVisible(),
		);
		await waitFor(() =>
			expect(within(dialog).getByText("Installing…")).toBeVisible(),
		);
	},
};

export const Failed: Story = {
	decorators: [
		(Story) => (
			<StoryElectronTrpcProvider
				answers={{
					"system.installGit": () => ({
						stage: "failed",
						reason: "install",
						downloadUrl: null,
					}),
					"system.detectGit": () => ({ installed: false }),
				}}
			>
				<Story />
			</StoryElectronTrpcProvider>
		),
	],
	play: async () => {
		const dialog = await within(document.body).findByRole("dialog");
		await waitFor(() =>
			expect(
				within(dialog).getByText("Couldn't set up Git on this computer."),
			).toBeVisible(),
		);
		await waitFor(() =>
			expect(
				within(dialog).getByRole("button", { name: /Get Git/ }),
			).toBeVisible(),
		);
	},
};
