import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { type BlockedChat, BlockedChatsList } from "./BlockedChatsList";

const AMBIGUOUS: BlockedChat = {
	sessionId: "chat-ambiguous",
	title: "Fix the flaky checkout test",
	blocked: "ambiguous",
	harness: "claude-acp",
	queuedCount: 1,
	pausedCount: 0,
	interrupted: true,
};

const MISSING: BlockedChat = {
	sessionId: "chat-missing",
	title: "Summarize last week's support tickets",
	blocked: "missing-provider",
	harness: "devin-acp",
	queuedCount: 0,
	pausedCount: 2,
	interrupted: false,
};

const ACCOUNT: BlockedChat = {
	sessionId: "chat-account",
	title: "Draft the release notes",
	blocked: "account",
	harness: "codex-acp",
	queuedCount: 3,
	pausedCount: 0,
	interrupted: true,
};

const meta = {
	component: BlockedChatsList,
	args: { chats: [AMBIGUOUS], onRetry: fn(), onDiscard: fn() },
	decorators: [
		(Story) => (
			<div className="w-[420px] p-4">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof BlockedChatsList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AmbiguousDelivery: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.click(canvas.getByRole("button", { name: "Send again…" }));
		expect(args.onRetry).not.toHaveBeenCalled();
		await userEvent.click(canvas.getByRole("button", { name: "Send again" }));
		expect(args.onRetry).toHaveBeenCalledWith("chat-ambiguous", true);
	},
};

export const MissingProvider: Story = {
	args: { chats: [MISSING] },
};

export const MissingProviderWithUnconfirmedDelivery: Story = {
	args: { chats: [{ ...MISSING, uncertainCount: 1 }] },
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.click(canvas.getByRole("button", { name: "Send again…" }));
		expect(args.onRetry).not.toHaveBeenCalled();
		await userEvent.click(canvas.getByRole("button", { name: "Send again" }));
		expect(args.onRetry).toHaveBeenCalledWith("chat-missing", true);
	},
};

export const SeveralBlocked: Story = {
	args: { chats: [AMBIGUOUS, MISSING, ACCOUNT] },
};
