import type { Meta, StoryObj } from "@storybook/react-vite";
import { expectSoundLayout } from "renderer/lib/storybook/layoutChecks";
import { expect, fn, userEvent, within } from "storybook/test";
import { LinkedParentBreadcrumb } from "./LinkedParentBreadcrumb";

const LONG_TITLE =
	"Plan the migration of every settings page to the new layout and list the risks for each one";

const meta = {
	component: LinkedParentBreadcrumb,
	decorators: [
		(Story, { parameters }) => (
			<div
				className="rounded-xl border"
				style={{ width: parameters.paneWidth ?? 640 }}
				data-testid="frame"
			>
				<Story />
			</div>
		),
	],
	args: {
		parentTitle: "Billing parent",
		childTitle: "Billing review",
		onBack: fn(),
	},
} satisfies Meta<typeof LinkedParentBreadcrumb>;

export default meta;
type Story = StoryObj<typeof meta>;

const frame = (canvasElement: HTMLElement) =>
	canvasElement.querySelector("[data-testid=frame]") ?? canvasElement;

export const WithTitles: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText("Billing review").getAttribute("aria-current"),
		).toBe("page");
		await userEvent.click(
			canvas.getByRole("button", { name: /Billing parent/ }),
		);
		await expect(args.onBack).toHaveBeenCalledOnce();
	},
};

export const FallbackNames: Story = {
	args: { parentTitle: "", childTitle: "" },
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText("Subagent chat").getAttribute("aria-current"),
		).toBe("page");
		await userEvent.click(canvas.getByRole("button", { name: /Parent chat/ }));
		await expect(args.onBack).toHaveBeenCalledOnce();
	},
};

export const LongTitlesNarrow: Story = {
	parameters: { paneWidth: 320 },
	args: { parentTitle: LONG_TITLE, childTitle: LONG_TITLE },
	play: async ({ canvasElement }) => expectSoundLayout(frame(canvasElement)),
};
