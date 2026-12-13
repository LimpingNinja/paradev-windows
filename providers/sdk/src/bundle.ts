import { createHash } from "node:crypto";
import { builtinModules } from "node:module";

export const SIGNATURE_FILE = "provider.sig.json";

const NATIVE_MARKERS = [
	'.node"',
	".node'",
	"process.dlopen",
	"node-gyp",
	"better-sqlite3",
	"better_sqlite3",
];

export function sha256Hex(data: Buffer | string): string {
	return createHash("sha256").update(data).digest("hex");
}

export function computeDigest(files: ReadonlyMap<string, Buffer>): string {
	const paths = [...files.keys()]
		.filter((entry) => entry !== SIGNATURE_FILE)
		.sort();
	const hash = createHash("sha256");
	for (const entry of paths) {
		const data = files.get(entry);
		if (!data) continue;
		hash.update(`${entry}\0${sha256Hex(data)}\n`, "utf8");
	}
	return `sha256:${hash.digest("hex")}`;
}

export function assertSelfContainedBundle(code: string, id: string): void {
	const builtins = new Set<string>();
	for (const name of builtinModules) {
		builtins.add(name);
		builtins.add(name.replace(/^node:/, ""));
	}
	const denied: string[] = [];
	const patterns = [
		/(?:from|import)\s*\(?\s*["']([^"']+)["']/g,
		/require\s*\(\s*["']([^"']+)["']/g,
		/import\s+["']([^"']+)["']/g,
	];
	const specifiers = new Set<string>();
	for (const pattern of patterns) {
		for (const match of code.matchAll(pattern)) {
			if (match[1]) specifiers.add(match[1]);
		}
	}
	for (const specifier of specifiers) {
		if (specifier.startsWith("node:")) continue;
		if (builtins.has(specifier)) continue;
		if (specifier.startsWith("./") || specifier.startsWith("../")) {
			denied.push(`relative import "${specifier}" was not bundled`);
			continue;
		}
		if (specifier.startsWith("/") || specifier.startsWith("file:")) {
			denied.push(`absolute import "${specifier}" is not self-contained`);
			continue;
		}
		denied.push(`bare runtime dependency "${specifier}" must be bundled`);
	}
	for (const marker of NATIVE_MARKERS) {
		if (code.includes(marker)) {
			denied.push(
				`native addon marker "${marker.trim()}" is not allowed in a portable worker`,
			);
		}
	}
	if (/\bBun\./.test(code)) {
		denied.push(
			"Bun runtime API found in the bundle; the worker must run on Node 22",
		);
	}
	if (denied.length) {
		throw new Error(
			`${id}: bundle is not self-contained:\n- ${denied.join("\n- ")}`,
		);
	}
}

export function serializeProviderPack(
	files: ReadonlyMap<string, Buffer>,
): Buffer {
	const digest = computeDigest(files);
	const entries = [...files.entries()]
		.filter(([entry]) => entry !== SIGNATURE_FILE)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([entry, data]) => ({
			path: entry,
			size: data.length,
			sha256: sha256Hex(data),
			data: data.toString("base64"),
		}));
	return Buffer.from(
		`${JSON.stringify({ format: 1, digest, files: entries })}\n`,
		"utf8",
	);
}
