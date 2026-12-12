import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CliUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import { freezeTime } from "renderer/lib/storybook/freezeTime";
import { expect, within } from "storybook/test";
import { LocalQuotaSectionView } from "./components/LocalQuotaSectionView";

const museAccount: CliUsageAccount = {
	agent: "muse",
	accountKey: "muse-cli",
	credentialKind: "subscription",
	sourceLabel: "Muse CLI",
	email: null,
	plan: "Muse Code Max Usage",
	status: "ok",
	statusDetail: null,
	windows: [
		{
			id: "window",
			label: "Current window",
			usedPercent: 12,
			resetsAt: new Date("2026-11-01T17:00:00Z"),
		},
		{
			id: "weekly",
			label: "Weekly",
			usedPercent: 34,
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
	args: { account: museAccount },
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

export const LiveQuota: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByText(/Muse Code Max Usage/)).toBeVisible();
		await expect(canvas.getByText("34%")).toBeVisible();
	},
};

export const SignedOut: Story = {
	args: {
		account: {
			...museAccount,
			plan: null,
			status: "signed_out",
			statusDetail: "Run `muse login` to sign in.",
			windows: [],
		},
	},
};

const devinAccount: CliUsageAccount = {
	...museAccount,
	agent: "devin",
	accountKey: "devin-cli",
	sourceLabel: "Devin CLI",
	email: "work@example.com",
	plan: "Pro",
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
};
export const Devin: Story = { args: { account: devinAccount } };
export const HiddenEmail: Story = {
	args: { account: devinAccount, hideEmails: true },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.queryByText(/work@example.com/)).toBeNull();
		await expect(canvas.getByText("Devin CLI")).toBeVisible();
	},
};
