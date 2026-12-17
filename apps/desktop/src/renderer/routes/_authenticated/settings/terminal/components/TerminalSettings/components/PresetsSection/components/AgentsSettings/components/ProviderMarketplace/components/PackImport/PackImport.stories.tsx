import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { PackImport, type PackPreview } from "./PackImport";

const PACK_TEXT = '{"format":1,"digest":"fixture"}\n';
const DIGEST =
	"sha256:2222222222222222222222222222222222222222222222222222222222222222";

const PREVIEW: PackPreview = {
	id: "acme-agent",
	harness: "acme-acp",
	label: "Acme Agent",
	description: "Chat with the Acme coding agent.",
	version: "1.0.0",
	publisher: "acme",
	binary: "acme",
	minVersion: "2.0.0",
	capabilities: ["chat", "models"],
	access: ["workspace", "usage"],
	digest: DIGEST,
	sizeBytes: PACK_TEXT.length,
	trust: "unsigned",
};

const meta = {
	component: PackImport,
	args: {
		canManage: true,
		onPreviewPack: fn(async () => PREVIEW),
		onStagePack: fn(async (input: { expectedDigest: string }) => ({
			id: PREVIEW.id,
			digest: input.expectedDigest,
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
} satisfies Meta<typeof PackImport>;

export default meta;
type Story = StoryObj<typeof meta>;

async function uploadPack(canvas: ReturnType<typeof within>) {
	const file = new File([PACK_TEXT], "acme-agent-1.0.0.pack.json", {
		type: "application/json",
	});
	await userEvent.upload(
		canvas.getByLabelText("Provider package file (.pack.json)"),
		file,
	);
	await waitFor(() => expect(canvas.getByText(DIGEST)).toBeVisible());
}

export const OfflineUnsignedInstall: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await uploadPack(canvas);
		await expect(canvas.getByText("Acme Agent")).toBeVisible();
		const stage = canvas.getByRole("button", {
			name: "Stage Acme Agent version 1.0.0",
		});
		await expect(stage).toBeDisabled();
		await userEvent.click(canvas.getByLabelText(/This pack is not signed/));
		await expect(stage).toBeEnabled();
		await userEvent.click(stage);
		await waitFor(() =>
			expect(args.onStagePack).toHaveBeenCalledWith({
				content: PACK_TEXT,
				expectedDigest: DIGEST,
				trustUnsigned: true,
			}),
		);
		await expect(args.onStaged).toHaveBeenCalledOnce();
		await expect(canvas.getByText(/It is not active yet/)).toBeVisible();
	},
};

export const PackRejected: Story = {
	args: {
		onPreviewPack: fn(async () => {
			throw new Error("Provider pack is not valid JSON.");
		}),
	},
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		const file = new File(["not a pack"], "broken.pack.json", {
			type: "application/json",
		});
		await userEvent.upload(
			canvas.getByLabelText("Provider package file (.pack.json)"),
			file,
		);
		await waitFor(() =>
			expect(canvas.getByText("This pack was not accepted")).toBeVisible(),
		);
		await expect(
			canvas.getByText(/its publisher was not trusted/),
		).toBeVisible();
		await expect(args.onStagePack).not.toHaveBeenCalled();
	},
};

export const UntrustedSignedPublisher: Story = {
	args: {
		onPreviewPack: fn(async () => ({
			...PREVIEW,
			trust: "untrusted-signed" as const,
			trustDetail:
				"No local trust root holds a key for publisher acme. Add it with paradev providers trust add before staging this package.",
		})),
	},
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		await uploadPack(canvas);
		await expect(
			canvas.getByText("This publisher is not trusted on this host"),
		).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: "Stage Acme Agent version 1.0.0" }),
		).toBeDisabled();
		await expect(args.onStagePack).not.toHaveBeenCalled();
	},
};

export const UnsupportedHost: Story = {
	args: { onPreviewPack: undefined, onStagePack: undefined },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByText(/does not support importing provider packs yet/),
		).toBeVisible();
		await expect(
			canvas.getByLabelText("Provider package file (.pack.json)"),
		).toBeDisabled();
	},
};
