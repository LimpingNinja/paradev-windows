import type { CliChatProvider } from "./harness";

export const MUSE_PRESET_ID = "muse";
export const MUSE_HARNESS_ID = "muse-msp";

export const nativeProviders: readonly CliChatProvider[] = [
	{
		agent: MUSE_PRESET_ID,
		harness: MUSE_HARNESS_ID,
		label: "Muse Code",
		signInCommand: "muse login",
		legacyFlag: "includeMuse",
		startModes: {
			modes: [
				{ id: "onRequest", label: "Default" },
				{ id: "promptUnmatched", label: "Ask for approval" },
				{ id: "denyUnmatched", label: "Deny unless allowed" },
				{ id: "allowAll", label: "Full access", fullAccess: true },
			],
			defaultModeId: "onRequest",
		},
	},
];
