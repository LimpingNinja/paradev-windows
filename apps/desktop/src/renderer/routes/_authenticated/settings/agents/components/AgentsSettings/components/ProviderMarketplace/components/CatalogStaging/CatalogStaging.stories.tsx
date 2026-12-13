import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { CatalogStaging } from "./CatalogStaging";

const PREVIEW = {
	publisher: "acme",
	expiresAt: "2031-01-01T00:00:00.000Z",
	entries: [
		{
			id: "acme-agent",
			version: "1.3.0",
			digest:
				"sha256:3333333333333333333333333333333333333333333333333333333333333333",
			label: "Acme Agent",
			description: "Chat with the Acme coding agent.",
		},
		{
			id: "acme-agent",
			version: "1.2.0",
			digest:
				"sha256:1111111111111111111111111111111111111111111111111111111111111111",
			label: "Acme Agent",
		},
	],
};

const meta = {
	component: CatalogStaging,
	args: {
		canManage: true,
		onPreviewCatalog: fn(async () => PREVIEW),
		onStageProvider: fn(async (input: { id: string; digest: string }) => ({
			id: input.id,
			digest: input.digest,
		})),
		onStaged: fn(),
	},
	decorators: [
		(Story) => (
			<div className="mx-auto max-w-3xl p-6">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof CatalogStaging>;

export default meta;
type Story = StoryObj<typeof meta>;

async function inspect(canvas: ReturnType<typeof within>) {
	await userEvent.type(
		canvas.getByLabelText("Signed catalog address (HTTPS)"),
		"https://catalog.example.com/providers.json",
	);
	await userEvent.click(
		canvas.getByRole("button", { name: "Inspect catalog" }),
	);
	await waitFor(() =>
		expect(canvas.getByText("Verified publisher:")).toBeVisible(),
	);
}

export const StageChosenVersion: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await inspect(canvas);
		await userEvent.click(
			canvas.getByRole("button", { name: "Stage Acme Agent version 1.2.0" }),
		);
		await waitFor(() =>
			expect(args.onStageProvider).toHaveBeenCalledWith({
				url: "https://catalog.example.com/providers.json",
				id: "acme-agent",
				digest:
					"sha256:1111111111111111111111111111111111111111111111111111111111111111",
			}),
		);
		await expect(args.onStaged).toHaveBeenCalledOnce();
		await expect(canvas.getByText(/It is not active yet/)).toBeVisible();
	},
};

export const RejectsNonHttps: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.type(
			canvas.getByLabelText("Signed catalog address (HTTPS)"),
			"http://catalog.example.com/providers.json",
		);
		await userEvent.click(
			canvas.getByRole("button", { name: "Inspect catalog" }),
		);
		await expect(canvas.getByText(/Plain HTTP is not allowed/)).toBeVisible();
		await expect(args.onPreviewCatalog).not.toHaveBeenCalled();
	},
};

export const UntrustedPublisher: Story = {
	args: {
		onPreviewCatalog: fn(async () => {
			throw new Error('Publisher "unknown-co" is not trusted on this host.');
		}),
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.type(
			canvas.getByLabelText("Signed catalog address (HTTPS)"),
			"https://catalog.example.com/providers.json",
		);
		await userEvent.click(
			canvas.getByRole("button", { name: "Inspect catalog" }),
		);
		await waitFor(() =>
			expect(canvas.getByText(/is not trusted on this host/)).toBeVisible(),
		);
		await expect(
			canvas.getByText(/this publisher was not trusted/),
		).toBeVisible();
	},
};

export const StageFailureKeepsEntries: Story = {
	args: {
		onStageProvider: fn(async () => {
			throw new Error("The package digest did not match the catalog entry.");
		}),
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await inspect(canvas);
		await userEvent.click(
			canvas.getByRole("button", { name: "Stage Acme Agent version 1.3.0" }),
		);
		await waitFor(() =>
			expect(canvas.getByText(/digest did not match/)).toBeVisible(),
		);
		await expect(
			canvas.getByRole("button", { name: "Stage Acme Agent version 1.3.0" }),
		).toBeVisible();
	},
};

export const ExpiredCatalog: Story = {
	args: {
		onPreviewCatalog: fn(async () => ({
			...PREVIEW,
			expiresAt: "2020-01-01T00:00:00.000Z",
		})),
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await inspect(canvas);
		await expect(canvas.getByText(/This catalog has expired/)).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: "Stage Acme Agent version 1.3.0" }),
		).toBeDisabled();
	},
};

export const ReadOnlyUser: Story = {
	args: { canManage: false },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText(/Only a local management user/),
		).toBeVisible();
		await expect(
			canvas.getByLabelText("Signed catalog address (HTTPS)"),
		).toBeDisabled();
	},
};

export const UnsupportedHost: Story = {
	args: { onPreviewCatalog: undefined, onStageProvider: undefined },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText(/does not support catalog staging yet/),
		).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: "Inspect catalog" }),
		).toBeDisabled();
	},
};
