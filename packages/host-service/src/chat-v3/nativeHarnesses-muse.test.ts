import { describe, expect, it } from "bun:test";
import {
	acpStartModes,
	chatStartModes,
	presetForChatHarness,
} from "@superset/chat/core";
import { valid } from "semver";
import {
	ACP_HARNESSES,
	acpHarnessForPreset,
	chatHarnessForPreset,
	cliFloor,
	harnessBinary,
	NATIVE_CHAT_HARNESSES,
} from "./acpCatalogue";
import { acpHarnessFactory } from "./acpHarnesses";
import { nativeHarnesses } from "./nativeHarnesses";

describe("NATIVE_CHAT_HARNESSES muse", () => {
	it("runs Muse over MSP with the chat package's preset and start mode", () => {
		expect(chatHarnessForPreset("muse")).toBe("muse-msp");
		expect(acpHarnessForPreset("muse")).toBe("muse-msp");
		expect(presetForChatHarness("muse-msp")).toBe("muse");
		const entry = NATIVE_CHAT_HARNESSES["muse-msp"];
		if (!entry) throw new Error("muse-msp catalogue entry missing");
		expect(entry.binary).toBe("muse");
		expect(valid(entry.minVersion)).not.toBeNull();
		expect(chatStartModes("muse")?.defaultModeId).toBe(entry.startModeId);
		expect(acpStartModes("muse")?.defaultModeId).toBe("onRequest");
		expect(harnessBinary("muse-msp")).toBe("muse");
		expect(cliFloor("muse-msp").minVersion).toBe(entry.minVersion);
	});

	it("never spawns an ACP server for a native harness", () => {
		expect(ACP_HARNESSES["muse-msp"]).toBeUndefined();
		expect(
			acpHarnessFactory("muse-msp", null as never, async () => null),
		).toBeNull();
	});

	it("registers a native factory for muse-msp", () => {
		const factories = nativeHarnesses(null as never, async () => null);
		expect(factories.get("muse-msp")).toBeFunction();
	});
});
