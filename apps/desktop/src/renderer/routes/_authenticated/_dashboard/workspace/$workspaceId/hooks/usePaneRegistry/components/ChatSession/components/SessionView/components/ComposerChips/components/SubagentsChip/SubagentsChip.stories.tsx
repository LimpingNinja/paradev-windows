import type { Meta, StoryObj } from "@storybook/react-vite";
import { freezeTime } from "renderer/lib/storybook/freezeTime";
import {
	expectInsideBox,
	expectNoPageScroll,
	expectReachableByTab,
} from "renderer/lib/storybook/layoutChecks";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { buildSubagentRows } from "../../../../utils/subagentRows";
import { LINKED_CHILDREN, NATIVE_ITEMS, NOW, SUBAGENTS } from "../../fixtures";
import { SubagentsChip } from "./SubagentsChip";

const mixed = buildSubagentRows({
	items: NATIVE_ITEMS,
	backgroundTasks: SUBAGENTS,
	linked: LINKED_CHILDREN,
	approvals: undefined,
});

const meta = {
	component: SubagentsChip,
	beforeEach: () => freezeTime(new Date(NOW)),
	decorators: [
		(Story, { parameters }) => (
			<div
				className="@container flex h-64 items-end"
				data-testid="pane"
				style={{ width: parameters.paneWidth ?? 640 }}
			>
				<Story />
			</div>
		),
	],
	args: {
		rows: mixed,
		onOpen: fn(),
		onStop: fn(async () => {}),
		onMoveToBackground: fn(),
		onOpenInTab: fn(),
		onArchiveLinked: fn(async () => true),
		onDetachLinked: fn(async () => true),
		onStopLinked: fn(async () => true),
	},
} satisfies Meta<typeof SubagentsChip>;

export default meta;
type Story = StoryObj<typeof meta>;

const pane = (canvasElement: HTMLElement) =>
	canvasElement.querySelector("[data-testid=pane]") ?? canvasElement;

export const NeedsInput: Story = {
	play: async ({ args, canvasElement }) => {
		const pill = within(canvasElement).getByRole("button", {
			name: /Needs input 1/,
		});
		await expectReachableByTab(pill, 3);
		await userEvent.keyboard("{Enter}");
		const row = await within(document.body).findByRole("button", {
			name: "Open Review the invoice export",
		});
		await waitFor(() => expect(row).toBeVisible());
		await expect(within(document.body).getByText("Needs input")).toBeVisible();
		await userEvent.click(row);
		await waitFor(() =>
			expect(args.onOpen).toHaveBeenCalledWith(
				expect.objectContaining({ kind: "linked" }),
			),
		);
	},
};

export const ArchiveFinished: Story = {
	play: async ({ canvasElement }) => {
		await userEvent.click(
			within(canvasElement).getByRole("button", { name: /Subagents/ }),
		);
		await userEvent.click(
			await within(document.body).findByRole("button", {
				name: /Archive finished/,
			}),
		);
		await waitFor(() =>
			expect(
				within(document.body).queryByText("Explore the billing router"),
			).toBeNull(),
		);
		await expect(
			within(document.body).getByText("Review the invoice export"),
		).toBeVisible();
	},
};

export const UnmanagedLinked: Story = {
	args: {
		rows: buildSubagentRows({
			items: NATIVE_ITEMS,
			backgroundTasks: undefined,
			linked: [
				{
					childSessionId: "child-invoice",
					parentSessionId: "session-1",
					parentItemId: "call-linked",
					title: "Review the invoice export",
					agent: "codex",
					status: "completed",
				},
			],
			approvals: undefined,
		}),
	},
	play: async ({ canvasElement }) => {
		await userEvent.click(
			within(canvasElement).getByRole("button", { name: /Subagents/ }),
		);
		await within(document.body).findByRole("button", {
			name: "Open Review the invoice export",
		});
		await expect(
			within(document.body).queryByRole("button", {
				name: "Detach Review the invoice export",
			}),
		).toBeNull();
	},
};

export const FinishedOnly: Story = {
	args: {
		rows: buildSubagentRows({
			items: NATIVE_ITEMS,
			backgroundTasks: undefined,
			linked: undefined,
			approvals: undefined,
		}),
	},
};

export const Narrow: Story = {
	parameters: { paneWidth: 200 },
	play: async ({ canvasElement }) => {
		await expect(
			within(canvasElement).getByRole("button", { name: /Needs input 1/ }),
		).toBeVisible();
		expectInsideBox(pane(canvasElement));
		expectNoPageScroll();
	},
};
