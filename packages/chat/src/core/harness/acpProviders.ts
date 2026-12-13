import type { CliChatProvider } from "./harness";

export const acpProviders: readonly CliChatProvider[] = [
	{
		agent: "devin",
		harness: "devin-acp",
		label: "Devin",
		signInCommand: "devin auth login",
		legacyFlag: "includeDevin",
		startModes: {
			modes: [
				{ id: "accept-edits", label: "Code" },
				{ id: "smart", label: "Smart" },
				{ id: "ask", label: "Ask" },
				{ id: "plan", label: "Plan" },
				{ id: "bypass", label: "Bypass Permissions", fullAccess: true },
			],
			defaultModeId: "accept-edits",
		},
	},
];
