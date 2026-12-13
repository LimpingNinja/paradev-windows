import { describe, expect, it } from "bun:test";
import { computeDigest, serializeProviderPack, sha256Hex } from "./bundle";
import { parseProviderManifest, validateProviderManifest } from "./manifest";

const base = {
	format: 1,
	api: 1,
	id: "example.studio",
	harness: "example-studio",
	version: "1.0.0",
	label: "Example Studio",
	description: "Demo",
	publisher: "example",
	binary: "example-agent",
	capabilities: ["chat", "controls"],
	access: ["workspace", "process"],
	engine: { kind: "worker", entry: "worker.mjs" },
	startModes: {
		modes: [
			{ id: "collaborate", label: "Collaborate", permissionLevel: "ask" },
			{ id: "review", label: "Review", permissionLevel: "read-only" },
		],
		defaultModeId: "collaborate",
	},
};

describe("validateProviderManifest", () => {
	it("accepts modes with permission levels without a monorepo import", () => {
		const manifest = parseProviderManifest(base);
		expect(manifest.startModes?.modes[1]?.permissionLevel).toBe("read-only");
	});

	it("rejects an unknown default mode and missing chat", () => {
		const result = validateProviderManifest({
			...base,
			capabilities: ["models"],
			startModes: { modes: base.startModes.modes, defaultModeId: "nope" },
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.issues.map((issue) => issue.message)).toContain(
				"Chat capability is required",
			);
			expect(result.issues.map((issue) => issue.message)).toContain(
				"Unknown default mode",
			);
		}
	});

	it("computes the installer digest and serializes a verifiable pack", () => {
		const files = new Map<string, Buffer>([
			["provider.json", Buffer.from("{}\n")],
			["worker.mjs", Buffer.from("console.log(1)\n")],
		]);
		const digest = computeDigest(files);
		expect(digest.startsWith("sha256:")).toBe(true);
		const pack = JSON.parse(serializeProviderPack(files).toString("utf8")) as {
			format: number;
			digest: string;
			files: { path: string; sha256: string }[];
		};
		expect(pack.format).toBe(1);
		expect(pack.digest).toBe(digest);
		expect(pack.files.map((file) => file.path)).toEqual([
			"provider.json",
			"worker.mjs",
		]);
		expect(pack.files[0]?.sha256).toBe(
			sha256Hex(files.get("provider.json") as Buffer),
		);
	});
});
