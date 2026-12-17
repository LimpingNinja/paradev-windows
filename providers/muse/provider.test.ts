import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { providerManifestSchema } from "../../packages/shared/src/chat-providers";
import { MUSE_EFFORTS, MUSE_FALLBACK_MODELS } from "./src/models";
import { MUSE_HARNESS_ID, MUSE_PRESET_ID, MUSE_START_MODES } from "./src/modes";

const manifest = providerManifestSchema.parse(
	JSON.parse(readFileSync(join(import.meta.dir, "provider.json"), "utf8")),
);

describe("muse provider manifest", () => {
	it("claims the muse preset and muse-msp harness for paradev", () => {
		expect(manifest.id).toBe(MUSE_PRESET_ID);
		expect(manifest.harness).toBe(MUSE_HARNESS_ID);
		expect(manifest.publisher).toBe("paradev");
		expect(manifest.binary).toBe("muse");
		expect(manifest.version).toBe("1.0.2");
		expect(manifest.minVersion).toBe("1.4.28");
		expect(manifest.loginArgs).toEqual(["login"]);
		expect(manifest.engine).toEqual({ kind: "worker", entry: "worker.mjs" });
	});

	it("advertises adapter behavior plus host-supplied delegation", () => {
		expect(manifest.capabilities).toEqual([
			"chat",
			"terminal",
			"models",
			"quota",
			"history",
			"resume",
			"fork",
			"steer",
			"tools",
			"images",
			"nativeChildren",
			"controls",
			"delegate",
		]);
		// Delegation is not implemented in this worker: the host supplies its
		// orchestration tools as managed MCP servers, which the adapter passes
		// through under the sessionMcp grant, independent of workspace trust.
		expect(manifest.access).toContain("managedTools");
		expect(manifest.access).toContain("delegation");
	});

	it("matches the adapter start modes, models and efforts", () => {
		expect(manifest.startModes?.defaultModeId).toBe(
			MUSE_START_MODES.defaultModeId,
		);
		expect(manifest.startModes?.modes.map((mode) => mode.id)).toEqual(
			MUSE_START_MODES.modes.map((mode) => mode.id),
		);
		expect(manifest.startModes?.modes).toEqual([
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
		]);
		expect(MUSE_START_MODES.modes.map((mode) => mode.permissionLevel)).toEqual(
			manifest.startModes?.modes.map((mode) => mode.permissionLevel) ?? [],
		);
		expect(manifest.models?.map((model) => model.id)).toEqual(
			MUSE_FALLBACK_MODELS.map((model) => model.id),
		);
		expect(manifest.efforts?.map((effort) => effort.id)).toEqual(
			MUSE_EFFORTS.map((effort) => effort.id),
		);
	});

	it("carries the terminal launch shape", () => {
		expect(manifest.terminal).toEqual({
			args: [],
			modelFlag: "--model",
			effortFlag: "--reasoning-effort",
			resumeArgs: ["resume"],
			promptArgs: ["exec"],
		});
	});
});
