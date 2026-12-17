import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { ModePicker } from "./ModePicker";

const meta = {
	component: ModePicker,
	parameters: { layout: "centered" },
	args: {
		currentModeId: "collaborate",
		modes: [
			{ id: "collaborate", label: "Collaborate" },
			{ id: "review", label: "Review" },
		],
		onSelect: fn(),
	},
} satisfies Meta<typeof ModePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Confirmed: Story = {};

export const Unconfirmed: Story = {
	args: { modeUnconfirmed: true },
};

export const ReconfirmOnlyMode: Story = {
	args: {
		modeUnconfirmed: true,
		currentModeId: "accept-edits",
		modes: [{ id: "accept-edits", label: "Code" }],
		iconOnly: true,
	},
	play: async ({ canvasElement, args }) => {
		const button = within(canvasElement).getByRole("button");
		button.focus();
		await userEvent.keyboard("{ArrowDown}");
		const option = await within(document.body).findByRole("menuitem", {
			name: /Approve edits.*Apply/,
		});
		await waitFor(() => expect(option).toHaveFocus());
		await userEvent.keyboard("{Enter}");
		await expect(args.onSelect).toHaveBeenCalledWith("accept-edits");
	},
};
