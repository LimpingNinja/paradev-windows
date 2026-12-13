import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CliUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import { expect, within } from "storybook/test";
import { LocalQuotaSectionView } from "./LocalQuotaSectionView";

const quotaProviders = [
	{ agent: "muse", label: "Muse Code", signInCommand: "muse login" },
	{ agent: "muse-msp", label: "Muse Code", signInCommand: "muse login" },
];

const okAccount: CliUsageAccount = {
	agent: "muse",
	accountKey: "personal",
	credentialKind: "subscription",
	sourceLabel: "Muse login",
	email: "alex@example.com",
	plan: "pro",
	status: "ok",
	statusDetail: null,
	windows: [
		{ id: "five_hour", label: "Session", usedPercent: 40, resetsAt: null },
		{ id: "seven_day", label: "Weekly", usedPercent: 65, resetsAt: null },
	],
	creditsBalance: null,
	extraUsage: null,
	selection: null,
	isDefault: true,
	fetchedAt: new Date("2026-11-01T12:00:00Z"),
};

const meta = {
	component: LocalQuotaSectionView,
	args: { account: okAccount, quotaProviders },
	decorators: [
		(Story) => (
			<div className="w-[420px]">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof LocalQuotaSectionView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const InstalledProviderQuota: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByText("Muse Code")).toBeVisible();
		await expect(canvas.getByText("alex@example.com")).toBeVisible();
		await expect(canvas.getByText("Session")).toBeVisible();
		await expect(canvas.getByText("Weekly")).toBeVisible();
	},
};

export const SignedOutProviderQuota: Story = {
	args: {
		account: {
			...okAccount,
			status: "signed_out",
			statusDetail: null,
			windows: [],
		},
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvasElement).toHaveTextContent("Signed out");
		await expect(canvas.getByText("muse login")).toBeVisible();
	},
};
