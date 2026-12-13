import { describe, expect, it } from "bun:test";
import {
	chatHarnessForPreset,
	chatStartModes,
	MUSE_HARNESS_ID,
	MUSE_PRESET_ID,
	presetForChatHarness,
} from "./harness";
import { nativeProviders } from "./nativeProviders";

describe("nativeProviders muse", () => {
	it("registers muse on the native MSP harness", () => {
		expect(MUSE_PRESET_ID).toBe("muse");
		expect(MUSE_HARNESS_ID).toBe("muse-msp");
		expect(chatHarnessForPreset("muse")).toBe("muse-msp");
		expect(presetForChatHarness("muse-msp")).toBe("muse");
	});

	it("carries sign-in, legacy quota flag and start modes", () => {
		const muse = nativeProviders.find((p) => p.agent === "muse");
		expect(muse?.signInCommand).toBe("muse login");
		expect(muse?.legacyFlag).toBe("includeMuse");
		expect(chatStartModes("muse")?.defaultModeId).toBe("onRequest");
		expect(chatStartModes("muse")?.modes.map((m) => m.id)).toEqual([
			"onRequest",
			"promptUnmatched",
			"denyUnmatched",
			"allowAll",
		]);
	});
});
