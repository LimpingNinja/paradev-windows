import { describe, expect, test } from "bun:test";
import {
	acpHarnessForPreset,
	acpStartModes,
	chatHarnessForPreset,
	chatStartModes,
	isChatHarness,
	presetForAcpHarness,
	presetForAnyHarness,
	presetForChatHarness,
} from "./harness";

describe("acpHarnessForPreset", () => {
	test("maps the agents that run as chats", () => {
		expect(acpHarnessForPreset("claude")).toBe("claude-acp");
		expect(acpHarnessForPreset("codex")).toBe("codex-acp");
		expect(acpHarnessForPreset("opencode")).toBe("opencode-acp");
		expect(acpHarnessForPreset("pi")).toBe("pi-acp");
		expect(acpHarnessForPreset("pdev")).toBe("pdev-acp");
		expect(acpHarnessForPreset("agy")).toBe("agy-acp");
		expect(acpHarnessForPreset("muse")).toBe("muse-msp");
		expect(chatHarnessForPreset("muse")).toBe("muse-msp");
	});

	test("anything else is not a chat", () => {
		expect(
			acpHarnessForPreset("3f1d9c2a-7b55-4e41-9a3e-6f0b2c8d1e77"),
		).toBeUndefined();
		expect(acpHarnessForPreset("amp")).toBeUndefined();
		expect(acpHarnessForPreset(null)).toBeUndefined();
		expect(acpHarnessForPreset(undefined)).toBeUndefined();
	});
});

describe("presetForAcpHarness", () => {
	test("reverses the ACP map only", () => {
		expect(presetForAcpHarness("claude-acp")).toBe("claude");
		expect(presetForAcpHarness("pdev-acp")).toBe("pdev");
		expect(presetForAcpHarness("claude-code")).toBeUndefined();
	});

	test("also reverses the native Muse harness", () => {
		expect(presetForAcpHarness("muse-msp")).toBe("muse");
		expect(presetForChatHarness("muse-msp")).toBe("muse");
		expect(isChatHarness("muse-msp")).toBe(true);
		expect(isChatHarness("claude-code")).toBe(false);
	});
});

describe("presetForAnyHarness", () => {
	test("also names the agent behind a pre-ACP harness", () => {
		expect(presetForAnyHarness("claude-acp")).toBe("claude");
		expect(presetForAnyHarness("claude-code")).toBe("claude");
		expect(presetForAnyHarness("codex")).toBe("codex");
		expect(presetForAnyHarness("muse-msp")).toBe("muse");
		expect(presetForAnyHarness("unknown")).toBeUndefined();
	});
});

describe("acpStartModes", () => {
	test("a start mode's default is one of its modes, and agents without known modes offer none", () => {
		for (const preset of ["claude", "codex", "pdev", "agy"]) {
			const start = acpStartModes(preset);
			expect(start?.modes.some((mode) => mode.id === start.defaultModeId)).toBe(
				true,
			);
		}
		expect(acpStartModes("opencode")).toBeUndefined();
		expect(acpStartModes("omp")).toBeUndefined();
	});

	test("offers Muse's approval modes, starting on request", () => {
		const start = chatStartModes("muse");
		expect(start?.defaultModeId).toBe("onRequest");
		expect(start?.modes.map((mode) => mode.id)).toEqual([
			"onRequest",
			"promptUnmatched",
			"denyUnmatched",
			"allowAll",
		]);
		expect(start?.modes.filter((mode) => mode.fullAccess)).toHaveLength(1);
		expect(start?.modes.find((mode) => mode.fullAccess)?.id).toBe("allowAll");
		expect(acpStartModes("muse")).toEqual(start);
	});
});
