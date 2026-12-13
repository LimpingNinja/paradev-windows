import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CliUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import { freezeTime } from "renderer/lib/storybook/freezeTime";
import { expect, within } from "storybook/test";
import { LocalQuotaSectionView } from "./components/LocalQuotaSectionView";

const devinAccount: CliUsageAccount = {
	agent: "devin",
	accountKey: "devin-cli",
	credentialKind: "subscription",
	sourceLabel: "Devin CLI",
	email: "work@example.com",
	plan: "Pro",
	status: "ok",
	statusDetail: null,
	windows: [
		{
			id: "daily",
			label: "Daily",
			usedPercent: 0,
			resetsAt: new Date("2026-11-02T00:00:00Z"),
		},
		{
			id: "weekly",
			label: "Weekly",
			usedPercent: 50,
			resetsAt: new Date("2026-11-03T00:00:00Z"),
		},
	],
	creditsBalance: null,
	extraUsage: null,
	selection: null,
	isDefault: false,
	fetchedAt: new Date("2026-11-01T12:00:00Z"),
};

const meta = {
	component: LocalQuotaSectionView,
	beforeEach: () => freezeTime(new Date("2026-11-01T12:00:00Z")),
	args: { account: devinAccount },
	decorators: [
		(Story) => (
			<div className="w-[720px] p-6">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof LocalQuotaSectionView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Devin: Story = {};
export const HiddenEmail: Story = {
	args: { hideEmails: true },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.queryByText(/work@example.com/)).toBeNull();
		await expect(canvas.getByText("Devin CLI")).toBeVisible();
	},
};
