import type { Meta, StoryObj } from "@storybook/react-vite";
import { freezeTime } from "renderer/lib/storybook/freezeTime";
import { expect, fn, userEvent, within } from "storybook/test";
import { RailUsageRing } from "./RailUsageRing";

const NOW = Date.parse("2026-11-25T16:00:00.000Z");
const HOUR_MS = 60 * 60_000;
const currentWindow = {
	id: "window",
	label: "Current window",
	usedPercent: 12,
	resetsAt: new Date(NOW + 5 * HOUR_MS),
};
const weekly = {
	id: "weekly",
	label: "Weekly",
	usedPercent: 34,
	resetsAt: new Date(NOW + 96 * HOUR_MS),
};
const meta = {
	component: RailUsageRing,
	beforeEach: () => freezeTime(new Date(NOW)),
	args: { onOpen: fn() },
} satisfies Meta<typeof RailUsageRing>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Muse: Story = {
	args: {
		entry: {
			account: {
				agent: "muse",
				credentialKind: "subscription",
				accountKey: "muse-cli",
				sourceLabel: "Muse CLI",
				email: null,
				plan: "Muse Code Max Usage",
				status: "ok",
				statusDetail: null,
				windows: [currentWindow, weekly],
				creditsBalance: null,
				extraUsage: null,
				selection: null,
				isDefault: false,
				fetchedAt: new Date(NOW),
			},
			rings: [currentWindow, weekly],
		},
	},
	play: async ({ canvasElement, args }) => {
		const ring = within(canvasElement).getByRole("button", {
			name: "Muse Code quota used: Current window 12%, Weekly 34%. Open usage settings",
		});
		await userEvent.click(ring);
		await expect(args.onOpen).toHaveBeenCalledOnce();
	},
};

export const ProvisionalUnknownSingleRing: Story = {
	args: {
		entry: {
			account: {
				agent: "acme-cli",
				credentialKind: "subscription",
				accountKey: "acme-cli-default",
				sourceLabel: "Acme CLI",
				email: null,
				plan: null,
				status: "ok",
				statusDetail: null,
				windows: [currentWindow],
				creditsBalance: null,
				extraUsage: null,
				selection: null,
				isDefault: false,
				fetchedAt: new Date(NOW),
			},
			rings: [currentWindow],
		},
	},
	play: async ({ canvasElement, args }) => {
		const ring = within(canvasElement).getByRole("button", {
			name: "acme-cli quota used: Current window 12%. Open usage settings",
		});
		await userEvent.click(ring);
		await expect(args.onOpen).toHaveBeenCalledOnce();
	},
};

export const UnknownProvider: Story = {
	args: {
		label: "Acme Code",
		entry: {
			account: {
				agent: "acme",
				credentialKind: "subscription",
				accountKey: "acme-cli",
				sourceLabel: "Acme CLI",
				email: null,
				plan: "Pro",
				status: "ok",
				statusDetail: null,
				windows: [currentWindow, weekly],
				creditsBalance: null,
				extraUsage: null,
				selection: null,
				isDefault: false,
				fetchedAt: new Date(NOW),
			},
			rings: [currentWindow, weekly],
		},
	},
	play: async ({ canvasElement, args }) => {
		const ring = within(canvasElement).getByRole("button", {
			name: "Acme Code quota used: Current window 12%, Weekly 34%. Open usage settings",
		});
		await userEvent.click(ring);
		await expect(args.onOpen).toHaveBeenCalledOnce();
	},
};
