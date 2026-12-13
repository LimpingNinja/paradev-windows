import { describe, expect, it } from "bun:test";
import { acpStartModes } from "@superset/chat/core";
import { ACP_HARNESSES, acpHarnessForPreset } from "./acpCatalogue";

describe("ACP_HARNESSES Devin", () => {
	it("starts Devin directly in its own ACP process with the CLI default mode", () => {
		expect(acpHarnessForPreset("devin")).toBe("devin-acp");
		expect(ACP_HARNESSES["devin-acp"]).toMatchObject({
			binary: "devin",
			args: ["acp", "--process-model", "in-process"],
			startModeId: "accept-edits",
			pluginMcpServers: true,
			protocolVersion: 1,
		});
		expect(
			acpStartModes("devin")
				?.modes.filter((mode) => mode.fullAccess)
				.map((mode) => mode.id),
		).toEqual(["bypass"]);
	});
});
