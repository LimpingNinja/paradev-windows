import { describe, expect, test } from "bun:test";
import { acpProviders } from "./acpProviders";
import {
	chatHarnessForPreset,
	chatStartModes,
	cliChatProviders,
	presetForChatHarness,
} from "./harness";

const devin = acpProviders.find((provider) => provider.agent === "devin");

describe("Devin ACP registration", () => {
	test("registers the devin preset on the devin-acp harness", () => {
		expect(devin).toMatchObject({ agent: "devin", harness: "devin-acp" });
		expect(cliChatProviders).toContain(devin);
		expect(chatHarnessForPreset("devin")).toBe("devin-acp");
		expect(presetForChatHarness("devin-acp")).toBe("devin");
	});

	test("signs in with the Devin CLI and keeps the legacy quota flag", () => {
		expect(devin?.label).toBe("Devin");
		expect(devin?.signInCommand).toBe("devin auth login");
		expect(devin?.legacyFlag).toBe("includeDevin");
	});

	test("offers the Devin modes with Code as the default", () => {
		const start = chatStartModes("devin");
		expect(start?.defaultModeId).toBe("accept-edits");
		expect(start?.modes.map((mode) => mode.id)).toEqual([
			"accept-edits",
			"smart",
			"ask",
			"plan",
			"bypass",
		]);
		expect(
			start?.modes.filter((mode) => mode.fullAccess).map((mode) => mode.id),
		).toEqual(["bypass"]);
		expect(devin?.startModes).toEqual(start);
	});
});
