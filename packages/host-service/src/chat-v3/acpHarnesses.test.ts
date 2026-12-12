import { describe, expect, it } from "bun:test";
import {
	acpStartModes,
	chatStartModes,
	presetForAcpHarness,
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
	UNGATED_VERSION,
} from "./acpCatalogue";
import { acpHarnessFactory } from "./acpHarnesses";

const entries = Object.entries(ACP_HARNESSES);

describe("ACP_HARNESSES", () => {
	it("serves every harness the product maps to", () => {
		const ids = entries.map(([id]) => id);
		expect(ids).toContain("claude-acp");
		expect(ids).toContain("codex-acp");
		expect(ids).toContain("pi-acp");
		expect(ids).toContain("pdev-acp");
		expect(ids).toContain("agy-acp");
	});

	it.each(
		entries,
	)("%s maps the same preset and start mode as the chat package", (id, entry) => {
		const preset = presetForAcpHarness(id);
		if (!preset) return;
		expect(acpHarnessForPreset(preset)).toBe(id);
		expect(acpStartModes(preset)?.defaultModeId).toBe(entry.startModeId);
	});

	it("starts Devin directly in its own ACP process with the CLI default mode", () => {
		expect(acpHarnessForPreset("devin")).toBe("devin-acp");
		expect(ACP_HARNESSES["devin-acp"]).toMatchObject({
			binary: "devin",
			args: ["acp", "--process-model", "in-process"],
			startModeId: "accept-edits",
			protocolVersion: 1,
		});
		expect(
			acpStartModes("devin")
				?.modes.filter((mode) => mode.fullAccess)
				.map((mode) => mode.id),
		).toEqual(["bypass"]);
	});

	it("runs pdev as its own ACP server with no adapter", () => {
		expect(acpHarnessForPreset("pdev")).toBe("pdev-acp");
		expect(ACP_HARNESSES["pdev-acp"]).toMatchObject({
			binary: "pdev",
			args: ["acp"],
		});
		expect(ACP_HARNESSES["pdev-acp"]?.adapter).toBeUndefined();
	});

	it.each(entries)("%s names a binary and a usable floor", (_id, entry) => {
		expect(entry.binary).not.toBe("");
		expect(valid(entry.minVersion)).not.toBeNull();
	});

	it.each(entries)("%s tells a gated reader how to upgrade", (_id, entry) => {
		if (entry.minVersion === UNGATED_VERSION) return;
		expect(entry.upgrade).toBeTypeOf("string");
		expect(entry.upgrade).not.toBe("");
	});

	it.each(entries)("%s can reach the CLI it translates for", (_id, entry) => {
		if (entry.adapter === undefined) return;
		expect(entry.executableEnv).not.toBe("");
	});
});

describe("NATIVE_CHAT_HARNESSES", () => {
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
});
