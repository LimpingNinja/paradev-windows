import { msg } from "@lingui/core/macro";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { i18n } from "@superset/i18n";
import { freezeTime } from "renderer/lib/storybook/freezeTime";
import {
	expectInsideBox,
	expectNoPageScroll,
} from "renderer/lib/storybook/layoutChecks";
import { expect, fn, within } from "storybook/test";
import { ComposerChips } from "./ComposerChips";
import {
	LINKED_CHILDREN,
	MANY_TASKS,
	NATIVE_ITEMS,
	NOW,
	SHELLS,
	SUBAGENTS,
} from "./fixtures";

const meta = {
	component: ComposerChips,
	beforeEach: () => freezeTime(new Date(NOW)),
	decorators: [
		(Story, { parameters }) => (
			<div
				className="flex h-24 flex-col justify-end border-b"
				data-testid="pane"
				style={{ width: parameters.paneWidth ?? 640 }}
			>
				<Story />
			</div>
		),
	],
	args: {
		backgroundTasks: [...SUBAGENTS, ...SHELLS],
		sessionId: "session-1",
		terminalId: "terminal-1",
		liveRefreshKey: 0,
		runningTurnId: null,
		onOpenSubagent: fn(),
		onStopTask: fn(async () => {}),
		onMoveToBackground: fn(),
		onOpenLinkedSubagent: fn(),
		onOpenLinkedSubagentTab: fn(),
		onArchiveLinkedSubagent: fn(async () => true),
		onDetachLinkedSubagent: fn(async () => true),
		onStopLinkedSubagent: fn(async () => true),
	},
} satisfies Meta<typeof ComposerChips>;

export default meta;
type Story = StoryObj<typeof meta>;

const pane = (canvasElement: HTMLElement) =>
	canvasElement.querySelector("[data-testid=pane]") ?? canvasElement;

export const SubagentsAndShells: Story = {};

export const SubagentsOnly: Story = { args: { backgroundTasks: SUBAGENTS } };

export const ShellsOnly: Story = { args: { backgroundTasks: SHELLS } };

export const LinkedNeedsInput: Story = {
	args: { items: NATIVE_ITEMS, linkedSubagents: LINKED_CHILDREN },
	play: async ({ canvasElement }) => {
		await expect(
			within(canvasElement).getByRole("button", { name: /Needs input 1/ }),
		).toBeVisible();
	},
};

export const NoWork: Story = { args: { backgroundTasks: undefined } };

export const ManyTasks: Story = {
	args: { backgroundTasks: MANY_TASKS },
	play: async ({ canvasElement }) => {
		expectInsideBox(pane(canvasElement));
		expectNoPageScroll();
	},
};

export const Narrow: Story = {
	parameters: { paneWidth: 320 },
	args: { backgroundTasks: MANY_TASKS },
	play: async ({ canvasElement }) => {
		const count = 9;
		await expect(
			within(canvasElement).getByRole("button", {
				name: (name) =>
					name.startsWith(i18n._(msg({ message: `Subagents · ${count}` }))),
			}),
		).toBeVisible();
		expectInsideBox(pane(canvasElement));
		expectNoPageScroll();
	},
};

export const Wide: Story = {
	parameters: { paneWidth: 1100 },
	args: { backgroundTasks: MANY_TASKS },
	play: async ({ canvasElement }) => {
		expectInsideBox(pane(canvasElement));
		expectNoPageScroll();
	},
};
