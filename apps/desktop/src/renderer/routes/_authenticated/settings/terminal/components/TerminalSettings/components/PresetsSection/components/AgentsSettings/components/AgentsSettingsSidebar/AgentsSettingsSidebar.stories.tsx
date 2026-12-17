import type { Meta, StoryObj } from "@storybook/react-vite";
import type { HostAgentConfig } from "@superset/host-service/settings";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { HOST_AGENT_PRESETS } from "@superset/shared/host-agent-presets";
import { expectNoSqueezedText } from "renderer/lib/storybook/layoutChecks";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { AgentsSettingsSidebar } from "./AgentsSettingsSidebar";

const PRESETS = HOST_AGENT_PRESETS.map((preset) => ({
	...preset,
	args: [...preset.args],
	promptArgs: [...preset.promptArgs],
	resumeArgs: [...preset.resumeArgs],
	forkArgs: [...preset.forkArgs],
	env: { ...preset.env },
}));

function config(
	presetId: string,
	label: string,
	order: number,
	command: string = presetId,
): HostAgentConfig {
	return {
		id: `0a1b2c3d-4e5f-4a6b-8c7d-${String(order).padStart(12, "0")}`,
		presetId,
		iconId: null,
		label,
		command,
		args: [],
		promptTransport: "argv",
		promptArgs: [],
		resumeArgs: [],
		forkArgs: [],
		env: {},
		order,
	};
}

function provider(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
		id: "muse",
		harness: "muse-msp",
		label: "Muse Code",
		binary: "muse",
		description: "",
		publisher: "paradev",
		version: "1.2.0",
		source: "installed",
		state: "ready",
		digest: "sha256:abc",
		access: [],
		capabilities: ["chat", "models"],
		...overrides,
	};
}

const PROVIDERS = [
	provider(),
	provider({
		id: "claude",
		harness: "claude-acp",
		label: "Claude Code",
		binary: "claude",
		source: "builtin",
		version: "bundled",
		digest: "bundled",
		capabilities: ["chat", "terminal", "models"],
	}),
	provider({
		id: "codex",
		harness: "codex-acp",
		label: "Codex",
		binary: "codex",
		source: "builtin",
		version: "bundled",
		digest: "bundled",
		capabilities: ["chat", "terminal", "models"],
	}),
];

const CONFIGS = [
	config("gemini", "Gemini", 0),
	config("muse", "Muse Code", 1),
	config("claude", "Claude Code", 2),
	config("custom", "Release notes helper", 3, "release-helper"),
	config("codex", "Codex", 4),
];

const meta = {
	component: AgentsSettingsSidebar,
	args: {
		configs: CONFIGS,
		presets: PRESETS,
		providers: PROVIDERS,
		providerSnapshotState: "loaded" as const,
		selectedAgentId: CONFIGS[1]?.id ?? null,
		isCreatingCustomAgent: false,
		isMarketplaceOpen: false,
		onOpenMarketplace: fn(),
		onSelectAgent: fn(),
		onAddAgent: fn(),
		onCreateCustomAgent: fn(),
		onReorder: fn(),
		onResetToDefaults: fn(),
		isAdding: false,
		isResetting: false,
	},
	decorators: [
		(Story) => (
			<div className="flex h-[600px]">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof AgentsSettingsSidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const GroupedByChatSupport: Story = {
	parameters: { a11y: { test: "error" } },
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		const chat = within(canvas.getByRole("region", { name: "Chat Agents" }));
		const consoleOnly = within(
			canvas.getByRole("region", { name: "Console-only Agents" }),
		);
		await expect(chat.getByRole("button", { name: "Muse Code" })).toBeVisible();
		await expect(chat.getByRole("button", { name: "Codex" })).toBeVisible();
		await expect(
			consoleOnly.getByRole("button", { name: "Gemini" }),
		).toBeVisible();
		await expect(
			consoleOnly.queryByRole("button", { name: "Muse Code" }),
		).toBeNull();
		await expect(
			chat
				.getByRole("button", { name: "Muse Code" })
				.getAttribute("aria-current"),
		).toBe("true");
		await expect(
			chat.getByRole("button", { name: "Codex" }).getAttribute("aria-current"),
		).toBeNull();
		expect(
			chat.getByRole("button", { name: "Drag to reorder Codex" }),
		).not.toBeNull();
		await userEvent.click(chat.getByRole("button", { name: "Codex" }));
		await expect(args.onSelectAgent).toHaveBeenCalledWith(CONFIGS[4]?.id);
	},
};

export const MarketplaceAtTop: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		const marketplace = canvas.getByRole("button", {
			name: "Chat Agent Marketplace",
		});
		const chatHeading = canvas.getByRole("heading", { name: "Chat Agents" });
		await expect(
			marketplace.compareDocumentPosition(chatHeading) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		await userEvent.click(marketplace);
		await expect(args.onOpenMarketplace).toHaveBeenCalledOnce();
	},
};

export const AddCustomConsoleAgent: Story = {
	play: async ({ args, canvasElement }) => {
		const canvas = within(canvasElement);
		const addButton = canvas.getByRole("button", {
			name: "Add custom console agent",
		});
		const lastConsoleRow = canvas.getByRole("button", {
			name: "Release notes helper",
		});
		await expect(
			lastConsoleRow.compareDocumentPosition(addButton) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		await userEvent.click(addButton);
		await expect(args.onCreateCustomAgent).toHaveBeenCalledOnce();
	},
};

export const OverflowAddPreset: Story = {
	play: async ({ args, canvasElement }) => {
		const amp = PRESETS.find((preset) => preset.presetId === "amp");
		if (!amp) throw new Error("Expected the Amp preset");
		await userEvent.click(
			within(canvasElement).getByRole("button", {
				name: "More agent actions",
			}),
		);
		const body = within(document.body);
		await waitFor(() => expect(body.getByRole("menu")).toBeVisible());
		await userEvent.click(body.getByRole("menuitem", { name: amp.label }));
		await expect(args.onAddAgent).toHaveBeenCalledWith(amp);
	},
};

export const OverflowReset: Story = {
	play: async ({ args, canvasElement }) => {
		await userEvent.click(
			within(canvasElement).getByRole("button", {
				name: "More agent actions",
			}),
		);
		const body = within(document.body);
		await waitFor(() => expect(body.getByRole("menu")).toBeVisible());
		await userEvent.click(
			body.getByRole("menuitem", { name: "Reset to defaults" }),
		);
		await expect(args.onResetToDefaults).toHaveBeenCalledOnce();
	},
};

export const LoadingClassification: Story = {
	args: { providers: [], providerSnapshotState: "unknown" },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByRole("heading", { name: "Agents" })).toBeVisible();
		await expect(
			canvas.queryByRole("heading", { name: "Chat Agents" }),
		).toBeNull();
		await expect(
			canvas.queryByRole("heading", { name: "Console-only Agents" }),
		).toBeNull();
		await expect(
			canvas.getByRole("button", { name: "Claude Code" }),
		).toBeVisible();
	},
};

export const ChatUnavailableStaysConsole: Story = {
	args: {
		providers: [
			provider({ state: "disabled" }),
			...PROVIDERS.filter((entry) => entry.id !== "muse"),
		],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		const chat = within(canvas.getByRole("region", { name: "Chat Agents" }));
		const consoleOnly = within(
			canvas.getByRole("region", { name: "Console-only Agents" }),
		);
		await expect(
			consoleOnly.getByRole("button", { name: "Muse Code" }),
		).toBeVisible();
		await expect(chat.queryByRole("button", { name: "Muse Code" })).toBeNull();
	},
};

export const EmptyChatGroup: Story = {
	args: {
		configs: [CONFIGS[0], CONFIGS[3]].filter(
			(entry): entry is HostAgentConfig => entry !== undefined,
		),
		selectedAgentId: CONFIGS[0]?.id ?? null,
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByRole("heading", { name: "Chat Agents" }),
		).toBeVisible();
		await expect(canvas.getByText("No chat agents yet.")).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Gemini" })).toBeVisible();
	},
};

export const Empty: Story = {
	args: { configs: [], selectedAgentId: null },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByText("No chat agents yet.")).toBeVisible();
		await expect(canvas.getByText("No console agents yet.")).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: "Add custom console agent" }),
		).toBeVisible();
	},
};

export const FilterHidesEmptyGroups: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.type(
			canvas.getByRole("textbox", { name: "Filter agents" }),
			"gemini",
		);
		await expect(
			canvas.getByRole("heading", { name: "Console-only Agents" }),
		).toBeVisible();
		await expect(
			canvas.queryByRole("heading", { name: "Chat Agents" }),
		).toBeNull();
		await expect(canvas.queryByText("No chat agents yet.")).toBeNull();
	},
};

export const FilterWithNoMatch: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.type(
			canvas.getByRole("textbox", { name: "Filter agents" }),
			"aider",
		);
		await expect(canvas.getByText('No agents match "aider".')).toBeVisible();
		await expect(
			canvas.queryByRole("heading", { name: "Chat Agents" }),
		).toBeNull();
	},
};

export const Adding: Story = {
	args: { isAdding: true },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByRole("button", { name: "Add custom console agent" }),
		).toBeDisabled();
		await expect(
			canvas.getByRole("button", { name: "More agent actions" }),
		).toBeDisabled();
	},
};

export const LongLabelsManyRows: Story = {
	args: {
		configs: [
			config(
				"claude",
				"Claude Code with the platform team's review and release prompts",
				0,
			),
			...Array.from({ length: 24 }, (_, index) =>
				config("codex", `Codex profile ${index + 1}`, index + 1),
			),
		],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		const label = canvas.getByText(/platform team's review/);
		await expect(label.clientWidth).toBeGreaterThanOrEqual(120);
		await expect(
			canvas.getAllByRole("button", { name: /^Drag to reorder / }),
		).toHaveLength(25);
		const sidebar = canvasElement.querySelector(".w-64");
		if (!sidebar) throw new Error("Expected the sidebar");
		await expect(sidebar.scrollWidth).toBeLessThanOrEqual(sidebar.clientWidth);
		expectNoSqueezedText(sidebar);
	},
};

export const MarketplaceCurrent: Story = {
	args: { isMarketplaceOpen: true },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas
				.getByRole("button", { name: "Chat Agent Marketplace" })
				.getAttribute("aria-current"),
		).toBe("true");
		await expect(
			canvas
				.getByRole("button", { name: "Muse Code" })
				.getAttribute("aria-current"),
		).toBeNull();
	},
};

export const CreatingCustomClearsAgent: Story = {
	args: { isCreatingCustomAgent: true },
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas
				.getByRole("button", { name: "Muse Code" })
				.getAttribute("aria-current"),
		).toBeNull();
		await expect(
			canvas
				.getByRole("button", { name: "Add custom console agent" })
				.getAttribute("aria-current"),
		).toBe("true");
	},
};

export const CustomOmpStaysConsole: Story = {
	args: {
		configs: [
			...CONFIGS,
			config("custom", "Team OMP", 5, "C:\\Tools\\omp.exe --yolo"),
		],
		providers: [
			...PROVIDERS,
			provider({
				id: "omp",
				harness: "omp-acp",
				label: "OMP",
				binary: "omp",
			}),
		],
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		const chat = within(canvas.getByRole("region", { name: "Chat Agents" }));
		const consoleOnly = within(
			canvas.getByRole("region", { name: "Console-only Agents" }),
		);
		await expect(
			consoleOnly.getByRole("button", { name: "Team OMP" }),
		).toBeVisible();
		await expect(chat.queryByRole("button", { name: "Team OMP" })).toBeNull();
	},
};
