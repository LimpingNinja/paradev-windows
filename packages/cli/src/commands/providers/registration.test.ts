import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const providersDir = import.meta.dir;
const commandsDir = path.dirname(providersDir);

function filesUnder(dir: string, suffix: string): string[] {
	const found: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) found.push(...filesUnder(full, suffix));
		else if (entry.name === suffix) found.push(full);
	}
	return found.sort();
}

// The same normalization the Windows CLI build applies to glob results, so a
// path found with "\" separators still registers as a "/" command path.
function commandPath(root: string, file: string): string[] {
	return path
		.relative(root, file)
		.replaceAll("\\", "/")
		.split("/")
		.slice(0, -1);
}

describe("providers command registration", () => {
	test("every command folder registers one unique path with a runnable command", async () => {
		const files = filesUnder(providersDir, "command.ts");
		const paths = files.map((file) => commandPath(commandsDir, file).join("/"));
		expect(new Set(paths).size).toBe(paths.length);
		expect(paths).toContain("providers/stage-catalog");
		expect(paths).toContain("providers/trust/revoke-digest");
		expect(paths).toHaveLength(21);

		for (const file of files) {
			const mod = (await import(file)) as {
				default: { description?: string; run?: unknown };
			};
			expect(typeof mod.default?.description).toBe("string");
			expect(mod.default.description?.length).toBeGreaterThan(0);
			expect(typeof mod.default?.run).toBe("function");
		}
	});

	test("group metas register and the provider alias collides with nothing", async () => {
		const metas = filesUnder(providersDir, "meta.ts");
		const groups = metas.map((file) =>
			commandPath(commandsDir, file).join("/"),
		);
		expect(groups).toEqual(["providers", "providers/trust"]);

		const topLevel = fs
			.readdirSync(commandsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
		expect(topLevel).not.toContain("provider");

		const meta = (await import("./meta")).default as { aliases?: string[] };
		expect(meta.aliases).toEqual(["provider"]);
	});
});
