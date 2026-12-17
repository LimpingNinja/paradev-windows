import { describe, expect, test } from "bun:test";
import { providerManifestSchema } from "./chat-providers";

function manifest(modes: unknown[]) {
	return {
		format: 1,
		api: 1,
		id: "example.studio",
		harness: "example-studio",
		version: "1.0.0",
		label: "Example Studio",
		description: "Fixture",
		publisher: "example",
		binary: "example-agent",
		capabilities: ["chat"],
		access: [],
		engine: { kind: "worker", entry: "worker.mjs" },
		startModes: { modes, defaultModeId: "collaborate" },
	};
}

describe("providerManifestSchema start mode permissionLevel", () => {
	test("accepts declared levels and keeps them", () => {
		const parsed = providerManifestSchema.parse(
			manifest([
				{ id: "collaborate", label: "Collaborate", permissionLevel: "ask" },
				{ id: "review", label: "Review", permissionLevel: "read-only" },
			]),
		);
		expect(parsed.startModes?.modes).toEqual([
			{ id: "collaborate", label: "Collaborate", permissionLevel: "ask" },
			{ id: "review", label: "Review", permissionLevel: "read-only" },
		]);
	});

	test("accepts a mode with no level, which a host must treat as unproven", () => {
		const parsed = providerManifestSchema.parse(
			manifest([{ id: "collaborate", label: "Collaborate" }]),
		);
		expect(parsed.startModes?.modes[0]?.permissionLevel).toBeUndefined();
	});

	test("rejects an unknown level", () => {
		expect(() =>
			providerManifestSchema.parse(
				manifest([
					{ id: "collaborate", label: "Collaborate", permissionLevel: "super" },
				]),
			),
		).toThrow();
	});

	test("rejects a fullAccess mode declared below full", () => {
		expect(() =>
			providerManifestSchema.parse(
				manifest([
					{
						id: "collaborate",
						label: "Collaborate",
						fullAccess: true,
						permissionLevel: "ask",
					},
				]),
			),
		).toThrow(/fullAccess/);
		const parsed = providerManifestSchema.parse(
			manifest([
				{
					id: "collaborate",
					label: "Collaborate",
					fullAccess: true,
					permissionLevel: "full",
				},
			]),
		);
		expect(parsed.startModes?.modes[0]?.permissionLevel).toBe("full");
	});
});
