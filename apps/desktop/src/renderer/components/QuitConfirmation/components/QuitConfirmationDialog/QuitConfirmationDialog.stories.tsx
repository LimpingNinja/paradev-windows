import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { QuitConfirmationDialog } from "./QuitConfirmationDialog";

const meta = {
	component: QuitConfirmationDialog,
	args: {
		open: true,
		displayName: "Paradev",
		onConfirm: fn(),
		onCancel: fn(),
	},
} satisfies Meta<typeof QuitConfirmationDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ args, canvasElement }) => {
		const body = within(canvasElement.ownerDocument.body);
		const quit = await body.findByRole("button", { name: "Quit" });
		await waitFor(() =>
			expect(body.getByText("Are you sure you want to quit?")).toBeVisible(),
		);
		await userEvent.click(body.getByRole("button", { name: "Cancel" }));
		await expect(args.onCancel).toHaveBeenCalledTimes(1);
		await expect(args.onConfirm).not.toHaveBeenCalled();
		await expect(quit).toBeVisible();
	},
};
