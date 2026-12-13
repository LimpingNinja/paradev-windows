import type { Meta, StoryObj } from "@storybook/react-vite";
import { freezeTime } from "renderer/lib/storybook/freezeTime";
import { expect, fn, userEvent, within } from "storybook/test";
import { RailUsageRing } from "./RailUsageRing";

const NOW = Date.parse("2026-11-25T16:00:00.000Z");
const HOUR_MS = 60 * 60_000;
const weekly = {
	id: "weekly",
	label: "Weekly",
	usedPercent: 40,
	resetsAt: new Date(NOW + 96 * HOUR_MS),
};
const meta = {
	component: RailUsageRing,
	beforeEach: () => freezeTime(new Date(NOW)),
	args: { onOpen: fn() },
} satisfies Meta<typeof RailUsageRing>;
export default meta;
type Story = StoryObj<typeof meta>;

const daily = {
	id: "daily",
	label: "Daily",
	usedPercent: 0,
	resetsAt: new Date(NOW + 8 * HOUR_MS),
};
export const Devin: Story = {
	args: {
		entry: {
			account: {
				agent: "devin",
				credentialKind: "subscription",
				accountKey: "devin-cli",
				sourceLabel: "Devin CLI",
				email: "work@example.com",
				plan: "Pro",
				status: "ok",
				statusDetail: null,
				windows: [daily, weekly],
				creditsBalance: null,
				extraUsage: null,
				selection: null,
				isDefault: false,
				fetchedAt: new Date(NOW),
			},
			rings: [daily, weekly],
		},
	},
	play: async ({ canvasElement, args }) => {
		const ring = within(canvasElement).getByRole("button", {
			name: "Devin quota used: Daily 0%, Weekly 40%. Open usage settings",
		});
		await userEvent.click(ring);
		await expect(args.onOpen).toHaveBeenCalledOnce();
	},
};
