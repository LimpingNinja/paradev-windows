export const DEVIN_PRESET_ID = "devin";
export const DEVIN_HARNESS_ID = "devin-acp";
export const DEVIN_BINARY = "devin";
export const DEVIN_ACP_ARGS = ["acp", "--process-model", "in-process"] as const;
export const DEVIN_PROTOCOL_VERSION = 1;
export const DEVIN_LOGIN_ARGS = ["auth", "login"] as const;

export const DEVIN_START_MODES = {
	modes: [
		{ id: "accept-edits", label: "Code" },
		{ id: "smart", label: "Smart" },
		{ id: "ask", label: "Ask" },
		{ id: "plan", label: "Plan" },
		{ id: "bypass", label: "Bypass Permissions", fullAccess: true },
	],
	defaultModeId: "accept-edits",
} as const;

/**
 * Terminal `--permission-mode` values the CLI accepts. Chat mode ids do not
 * map one to one: chat `ask` and `plan` have no terminal flag, and full
 * access is `dangerous` on the CLI but `bypass` over ACP.
 */
export const DEVIN_TERMINAL_MODES = [
	{ id: "auto", label: "Auto", args: ["--permission-mode", "auto"] },
	{
		id: "accept-edits",
		label: "Code",
		args: ["--permission-mode", "accept-edits"],
	},
	{ id: "smart", label: "Smart", args: ["--permission-mode", "smart"] },
	{
		id: "dangerous",
		label: "Bypass permissions",
		args: ["--permission-mode", "dangerous"],
	},
] as const;

export function devinTerminalModeArgs(mode: string | undefined): string[] {
	if (!mode) return [];
	const option = DEVIN_TERMINAL_MODES.find((entry) => entry.id === mode);
	return option ? [...option.args] : [];
}
