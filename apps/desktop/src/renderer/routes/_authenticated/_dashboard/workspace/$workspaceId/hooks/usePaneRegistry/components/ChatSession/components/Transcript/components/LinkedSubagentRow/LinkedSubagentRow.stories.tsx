import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import type { LinkedSubagent } from "../../../../utils/linkedSubagents";
import { LONG_SENTENCE, toolCall } from "../ToolCallRow/fixtures";
import {
	expectLaidOut,
	NARROW_PANE,
	paneDecorator,
} from "../ToolCallRow/storyChecks";
import { LinkedSubagentRow } from "./LinkedSubagentRow";

const delegationCall = toolCall({
	id: "call-9",
	title: "Delegate the billing review",
	toolKind: "other",
	toolName: "paradev_subagent",
	subagent: true,
	subagentStatus: "running",
	status: "running",
	content: [],
});

const linkedChild = (
	overrides: Partial<LinkedSubagent> = {},
): LinkedSubagent => ({
	childSessionId: "child-9",
	parentSessionId: "parent-1",
	parentItemId: "call-9",
	title: "Billing review",
	agent: "codex",
	status: "running",
	...overrides,
});

const meta = {
	component: LinkedSubagentRow,
	decorators: [paneDecorator],
	args: { item: delegationCall, linked: linkedChild(), onOpen: fn() },
} satisfies Meta<typeof LinkedSubagentRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = {
	play: async ({ canvasElement, args }) => {
		await userEvent.click(
			within(canvasElement).getByRole("button", {
				name: "Open Billing review",
			}),
		);
		await expect(args.onOpen).toHaveBeenCalledOnce();
	},
};

export const Finished: Story = {
	args: {
		item: { ...delegationCall, status: "completed" },
		linked: linkedChild({ status: "completed" }),
	},
};

export const Failed: Story = {
	args: {
		item: { ...delegationCall, status: "failed" },
		linked: linkedChild({ status: "failed" }),
	},
};

export const Stopped: Story = {
	args: {
		item: { ...delegationCall, status: "canceled" },
		linked: linkedChild({ status: "cancelled" }),
	},
};

export const LongTitleNarrow: Story = {
	args: { linked: linkedChild({ title: LONG_SENTENCE }) },
	parameters: { paneWidth: NARROW_PANE },
	play: async ({ canvasElement }) => expectLaidOut(canvasElement),
};
