export const MUSE_PRESET_ID = "muse";
export const MUSE_HARNESS_ID = "muse-msp";
export const MUSE_SIGN_IN_COMMAND = "muse login";

export type MuseStartMode = {
	id: string;
	label: string;
	fullAccess?: true;
	permissionLevel?: "read-only" | "ask" | "auto" | "full";
};

/** Approval modes the Muse MSP host accepts, as shipped in the embedded provider. */
export const MUSE_START_MODES: {
	modes: readonly MuseStartMode[];
	defaultModeId: string;
} = {
	modes: [
		{ id: "onRequest", label: "Default" },
		{
			id: "promptUnmatched",
			label: "Ask for approval",
			permissionLevel: "auto",
		},
		{
			id: "denyUnmatched",
			label: "Deny unless allowed",
			permissionLevel: "ask",
		},
		{ id: "allowAll", label: "Full access", fullAccess: true },
	],
	defaultModeId: "onRequest",
};
