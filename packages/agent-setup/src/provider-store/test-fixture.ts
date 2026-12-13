import fs from "node:fs";
import path from "node:path";

let seq = 0;

export function makeProviderDir(
	root: string,
	overrides: Record<string, unknown> = {},
	worker = "export {};\n",
): string {
	seq += 1;
	const dir = path.join(root, `src-${seq}`);
	fs.mkdirSync(dir, { recursive: true });
	const manifest = {
		format: 1,
		api: 1,
		id: "example.studio",
		harness: "example-studio",
		version: "1.0.0",
		label: "Example Studio",
		description: "A test provider",
		publisher: "example",
		binary: "example",
		capabilities: ["chat"],
		access: ["workspace"],
		engine: { kind: "worker", entry: "worker.mjs" },
		...overrides,
	};
	fs.writeFileSync(
		path.join(dir, "provider.json"),
		`${JSON.stringify(manifest, null, "\t")}\n`,
	);
	fs.writeFileSync(path.join(dir, "worker.mjs"), worker);
	return dir;
}
