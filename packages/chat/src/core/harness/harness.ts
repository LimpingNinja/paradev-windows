/**
 * Preset id — not a config id — to the harness that runs it as a chat. The two
 * are different spaces: a config id is a per-user UUID, and every lookup here
 * takes the preset the config was built from.
 *
 * Most entries run over ACP. `muse-msp` is native: the host drives
 * `muse serve` (MSP) directly and must never spawn an ACP server for it.
 *
 * Mirrors the harnesses the host registers. An agent listed here that the host
 * cannot run is worse than an omission: its terminal is replaced by a chat
 * whose session never starts.
 */
export const MUSE_PRESET_ID = "muse";
export const MUSE_HARNESS_ID = "muse-msp";

const CHAT_HARNESS_BY_PRESET: Record<string, string> = {
	claude: "claude-acp",
	codex: "codex-acp",
	devin: "devin-acp",
	agy: "agy-acp",
	opencode: "opencode-acp",
	pi: "pi-acp",
	pdev: "pdev-acp",
	[MUSE_PRESET_ID]: MUSE_HARNESS_ID,
};

export type ChatStartMode = { id: string; label: string; fullAccess?: true };
export type AcpStartMode = ChatStartMode;

const CHAT_START_MODES: Record<
	string,
	{ modes: readonly ChatStartMode[]; defaultModeId: string }
> = {
	"claude-acp": {
		modes: [
			{ id: "default", label: "Ask for approval" },
			{ id: "acceptEdits", label: "Approve edits" },
			{ id: "auto", label: "Approve for me" },
			{ id: "plan", label: "Plan" },
			{ id: "bypassPermissions", label: "Full access", fullAccess: true },
		],
		defaultModeId: "bypassPermissions",
	},
	"codex-acp": {
		modes: [
			{ id: "read-only", label: "Read-only" },
			{ id: "workspace-write", label: "Workspace access" },
			{ id: "agent", label: "Auto review" },
			{ id: "agent-full-access", label: "Full access", fullAccess: true },
		],
		defaultModeId: "agent-full-access",
	},
	"devin-acp": {
		modes: [
			{ id: "accept-edits", label: "Code" },
			{ id: "smart", label: "Smart" },
			{ id: "ask", label: "Ask" },
			{ id: "plan", label: "Plan" },
			{ id: "bypass", label: "Bypass Permissions", fullAccess: true },
		],
		defaultModeId: "accept-edits",
	},
	"agy-acp": {
		modes: [
			{ id: "default", label: "Ask for approval" },
			{ id: "accept-edits", label: "Approve edits" },
			{ id: "auto", label: "Approve for me" },
			{ id: "plan", label: "Plan" },
		],
		defaultModeId: "auto",
	},
	"pdev-acp": {
		modes: [
			{ id: "default", label: "Ask for approval" },
			{ id: "auto", label: "Approve for me" },
			{ id: "bypassPermissions", label: "Full access", fullAccess: true },
		],
		defaultModeId: "bypassPermissions",
	},
	[MUSE_HARNESS_ID]: {
		modes: [
			{ id: "onRequest", label: "Default" },
			{ id: "promptUnmatched", label: "Ask for approval" },
			{ id: "denyUnmatched", label: "Deny unless allowed" },
			{ id: "allowAll", label: "Full access", fullAccess: true },
		],
		defaultModeId: "onRequest",
	},
};

export function chatStartModes(
	presetId: string | null | undefined,
): { modes: readonly ChatStartMode[]; defaultModeId: string } | undefined {
	const harness = chatHarnessForPreset(presetId);
	return harness ? CHAT_START_MODES[harness] : undefined;
}

/** Kept for callers written when every chat ran over ACP; covers `muse-msp` too. */
export function acpStartModes(
	presetId: string | null | undefined,
): { modes: readonly AcpStartMode[]; defaultModeId: string } | undefined {
	return chatStartModes(presetId);
}

/** Harness ids from before ACP, still on old sessions. Display only. */
const LEGACY_PRESET_BY_HARNESS: Record<string, string> = {
	"claude-code": "claude",
	codex: "codex",
};

export function chatHarnessForPreset(
	presetId: string | null | undefined,
): string | undefined {
	return presetId ? CHAT_HARNESS_BY_PRESET[presetId] : undefined;
}

/** Kept for callers written when every chat ran over ACP; covers `muse-msp` too. */
export function acpHarnessForPreset(
	presetId: string | null | undefined,
): string | undefined {
	return chatHarnessForPreset(presetId);
}

export function presetForChatHarness(harness: string): string | undefined {
	return Object.entries(CHAT_HARNESS_BY_PRESET).find(
		([, candidate]) => candidate === harness,
	)?.[0];
}

/** Kept for callers written when every chat ran over ACP; covers `muse-msp` too. */
export function presetForAcpHarness(harness: string): string | undefined {
	return presetForChatHarness(harness);
}

export function isChatHarness(harness: string): boolean {
	return presetForChatHarness(harness) !== undefined;
}

/**
 * The agent to show for any chat, including one on a pre-ACP harness. Not for
 * deciding what to open as a chat: an old harness cannot be driven like one.
 */
export function presetForAnyHarness(harness: string): string | undefined {
	return presetForAcpHarness(harness) ?? LEGACY_PRESET_BY_HARNESS[harness];
}
