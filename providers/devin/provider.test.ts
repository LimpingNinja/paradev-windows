import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { providerManifestSchema } from "../../packages/shared/src/chat-providers";
import {
	DEVIN_ACP_ARGS,
	DEVIN_BINARY,
	DEVIN_HARNESS_ID,
	DEVIN_LOGIN_ARGS,
	DEVIN_PRESET_ID,
	DEVIN_START_MODES,
} from "./src/modes";
import { DEVIN_EFFORTS, DEVIN_FALLBACK_MODELS } from "./src/models";

const manifest = providerManifestSchema.parse(
	JSON.parse(readFileSync(join(import.meta.dir, "provider.json"), "utf8")),
);

describe("devin provider manifest", () => {
	it("claims the devin preset and devin-acp harness for paradev", () => {
		expect(manifest.id).toBe(DEVIN_PRESET_ID);
		expect(manifest.harness).toBe(DEVIN_HARNESS_ID);
		expect(manifest.publisher).toBe("paradev");
		expect(manifest.binary).toBe(DEVIN_BINARY);
		expect(manifest.minVersion).toBe("0.0.0");
		expect(manifest.loginArgs).toEqual([...DEVIN_LOGIN_ARGS]);
		expect(manifest.engine).toEqual({ kind: "worker", entry: "worker.mjs" });
	});

	it("advertises only behavior the adapter implements", () => {
		expect(manifest.capabilities).toEqual([
			"chat",
			"terminal",
			"models",
			"quota",
			"history",
			"resume",
			"steer",
			"tools",
			"images",
			"nativeChildren",
			"controls",
			"delegate",
		]);
		expect(manifest.access).toContain("managedTools");
		expect(manifest.access).toContain("delegation");
	});

	it("matches the adapter start modes, models and efforts", () => {
		expect(manifest.startModes?.defaultModeId).toBe(
			DEVIN_START_MODES.defaultModeId,
		);
		expect(manifest.startModes?.modes.map((mode) => mode.id)).toEqual(
			DEVIN_START_MODES.modes.map((mode) => mode.id),
		);
		expect(
			manifest.startModes?.modes
				.filter((mode) => mode.fullAccess)
				.map((mode) => mode.id),
		).toEqual(["bypass"]);
		expect(manifest.models?.map((model) => model.id)).toEqual(
			DEVIN_FALLBACK_MODELS.map((model) => model.id),
		);
		expect(manifest.efforts?.map((effort) => effort.id)).toEqual(
			DEVIN_EFFORTS.map((effort) => effort.id),
		);
	});

	it("runs one ACP v1 process per chat", () => {
		expect([...DEVIN_ACP_ARGS]).toEqual([
			"acp",
			"--process-model",
			"in-process",
		]);
	});

	it("carries the terminal launch shape", () => {
		expect(manifest.terminal).toMatchObject({
			args: ["--permission-mode", "dangerous"],
			modelFlag: "--model",
			effortFlag: null,
			requiresModel: true,
			modeFlag: "--permission-mode",
			resumeArgs: ["--resume"],
			promptArgs: ["--"],
		});
		expect(
			manifest.terminal?.modes?.find((mode) => mode.id === "bypass")?.value,
		).toBe("dangerous");
	});
});
