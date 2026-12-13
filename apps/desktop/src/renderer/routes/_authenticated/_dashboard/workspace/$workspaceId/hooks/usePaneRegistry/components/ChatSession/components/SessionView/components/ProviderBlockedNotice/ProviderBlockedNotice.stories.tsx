import { msg } from "@lingui/core/macro";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { i18n } from "@superset/i18n";
import {
	expectReachableByTab,
	expectSoundLayout,
} from "renderer/lib/storybook/layoutChecks";
import { expect, fn, userEvent, within } from "storybook/test";
import { ProviderBlockedNotice } from "./ProviderBlockedNotice";

const meta = {
	component: ProviderBlockedNotice,
	decorators: [
		(Story, { parameters }) => (
			<div data-testid="pane" style={{ width: parameters.paneWidth ?? 640 }}>
				<Story />
			</div>
		),
	],
	args: {
		label: "Muse Code",
		onRestore: fn(),
		others: [{ presetId: "claude", label: "Claude" }],
		onContinue: fn(),
	},
} satisfies Meta<typeof ProviderBlockedNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

const notice = (canvasElement: HTMLElement) =>
	canvasElement.querySelector("output") ?? canvasElement;

export const Missing: Story = {
	play: async ({ args, canvasElement }) => {
		await expectReachableByTab(
			within(canvasElement).getByRole("button", {
				name: i18n._(msg({ message: "Restore" })),
			}),
			3,
		);
		await userEvent.keyboard("{Enter}");
		await expect(args.onRestore).toHaveBeenCalled();
	},
};

export const SignedOut: Story = {
	args: {
		detail: "Signed out",
		signInCommand: "muse login",
	},
};

export const NarrowMissing: Story = {
	parameters: { paneWidth: 320 },
	play: async ({ canvasElement }) =>
		expectSoundLayout(
			notice(canvasElement),
			canvasElement.querySelector("[data-testid=pane]"),
		),
};
