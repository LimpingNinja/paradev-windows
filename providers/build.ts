import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { providerManifestSchema } from "../packages/shared/src/chat-providers";

declare const Bun:
	| {
			build: (options: {
				entrypoints: string[];
				target: "node";
				format: "esm";
				minify: boolean;
				external: string[];
				plugins: import("bun").BunPlugin[];
			}) => Promise<{
				success: boolean;
				outputs: { text: () => Promise<string> }[];
				logs: { message: string }[];
			}>;
	  }
	| undefined;

const providersRoot = dirname(fileURLToPath(import.meta.url));
const distRoot = join(providersRoot, "dist");
const artifactsRoot = join(providersRoot, "artifacts");
const SIGNATURE_FILE = "provider.sig.json";
const SKIP_DIRS = new Set(["dist", "sdk", "artifacts"]);
const PNG_SIGNATURE = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const MAX_ICON_BYTES = 2 * 1024 * 1024;
const NATIVE_MARKERS = [
	'.node"',
	".node'",
	"process.dlopen",
	"node-gyp",
	"better-sqlite3",
	"better_sqlite3",
];

type BuildOutcome =
	| {
			kind: "built";
			id: string;
			version: string;
			files: string[];
			digest: string;
	  }
	| { kind: "skipped"; name: string; reason: string };

export function sha256Hex(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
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

function isPng(bytes: Buffer): boolean {
	return (
		bytes.length >= PNG_SIGNATURE.length &&
		bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
	);
}

function builtinSet(): Set<string> {
	const names = new Set<string>();
	for (const name of builtinModules) {
		names.add(name);
		names.add(name.replace(/^node:/, ""));
	}
	return names;
}

export function scanBundle(code: string, id: string): void {
	const builtins = builtinSet();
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

function readManifest(providerDir: string) {
	const manifestPath = join(providerDir, "provider.json");
	const raw = readFileSync(manifestPath, "utf8");
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
	} catch (error) {
		throw new Error(
			`${manifestPath}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const result = providerManifestSchema.safeParse(parsed);
	if (!result.success) {
		const issues = result.error.issues
			.map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`)
			.join("\n- ");
		throw new Error(`${manifestPath}: invalid provider manifest:\n- ${issues}`);
	}
	return { manifest: result.data, raw };
}

const usageLimitPrefixes: import("bun").BunPlugin = {
	name: "chat-usage-limit-prefixes",
	setup(build) {
		const runtime = join(providersRoot, "../packages/chat-runtime");
		const usageLimit = join(runtime, "src/harness/usageLimit/usageLimit.ts");
		build.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, (args) => {
			if (resolve(args.importer) !== usageLimit) return;
			return { path: args.path, namespace: "usage-limit-prefixes" };
		});
		build.onLoad({ filter: /.*/, namespace: "usage-limit-prefixes" }, () => {
			const { USAGE_LIMIT_ERROR_PREFIXES } = createRequire(
				join(runtime, "package.json"),
			)("@anthropic-ai/claude-agent-sdk");
			return { loader: "object", exports: { USAGE_LIMIT_ERROR_PREFIXES } };
		});
	},
};

async function buildWorkerBundle(
	providerDir: string,
	id: string,
): Promise<string> {
	if (typeof Bun === "undefined" || typeof Bun.build !== "function") {
		throw new Error(
			"providers/build.ts must run with Bun: bun run providers/build.ts [name...]",
		);
	}
	const entry = join(providerDir, "worker.ts");
	let result: {
		success: boolean;
		outputs: { text: () => Promise<string> }[];
		logs: { message: string }[];
	};
	try {
		result = await Bun.build({
			entrypoints: [entry],
			target: "node",
			format: "esm",
			minify: false,
			external: [],
			plugins: [usageLimitPrefixes],
		});
	} catch (error) {
		const nested =
			error instanceof AggregateError
				? error.errors
				: Array.isArray((error as { errors?: unknown[] }).errors)
					? (error as { errors: unknown[] }).errors
					: [error];
		const detail = nested
			.map((entryError) => {
				const record = entryError as {
					message?: string;
					position?: { file?: string; line?: number };
				};
				const where = record.position?.file
					? ` at ${record.position.file}:${record.position.line ?? "?"}`
					: "";
				return `${record.message ?? String(entryError)}${where}`;
			})
			.join("\n");
		throw new Error(`${id}: bun build failed:\n${detail}`);
	}
	if (!result.success) {
		const logs = result.logs
			.map((log) => {
				const record = log as unknown as Record<string, unknown>;
				const message =
					typeof record.message === "string" ? record.message : "";
				const position = record.position as
					| { file?: string; line?: number }
					| undefined;
				const where = position?.file
					? ` at ${position.file}:${position.line ?? "?"}`
					: "";
				return message ? `${message}${where}` : JSON.stringify(log);
			})
			.join("\n");
		throw new Error(`${id}: bun build failed:\n${logs}`);
	}
	const output = result.outputs[0];
	if (!output) throw new Error(`${id}: bun build produced no output`);
	const code = await output.text();
	scanBundle(code, id);
	return code;
}

export async function buildProviderDir(
	providerDir: string,
	distRootPath: string,
	explicit: boolean,
): Promise<BuildOutcome> {
	const name = providerDir.split(/[\\/]/).filter(Boolean).pop() ?? providerDir;
	if (!existsSync(providerDir) || !statSync(providerDir).isDirectory()) {
		throw new Error(`${name}: no provider directory at ${providerDir}`);
	}
	const manifestPath = join(providerDir, "provider.json");
	if (!existsSync(manifestPath)) {
		if (explicit)
			throw new Error(`${name}: providers/${name}/provider.json is missing`);
		return { kind: "skipped", name, reason: "no provider.json yet" };
	}
	const { manifest } = readManifest(providerDir);
	const id = manifest.id;
	if (
		manifest.engine.kind === "worker" &&
		!existsSync(join(providerDir, "worker.ts"))
	) {
		const reason = "worker engine declared but worker.ts is missing";
		if (explicit) throw new Error(`${name}: ${reason}`);
		return { kind: "skipped", name, reason };
	}

	const outDir = resolve(distRootPath, id);
	if (
		outDir !== resolve(distRootPath) &&
		!outDir.startsWith(`${resolve(distRootPath)}\\`) &&
		!outDir.startsWith(`${resolve(distRootPath)}/`)
	) {
		throw new Error(`${id}: output path escapes the dist root`);
	}

	let workerCode: string | null = null;
	if (manifest.engine.kind === "worker") {
		workerCode = await buildWorkerBundle(providerDir, id);
	}

	const sourceIcon = join(providerDir, "icon.png");
	let iconBytes: Buffer | null = null;
	if (manifest.icon) {
		if (!existsSync(sourceIcon)) {
			throw new Error(
				`${id}: manifest declares icon.png but providers/${name}/icon.png is missing`,
			);
		}
		iconBytes = readFileSync(sourceIcon);
		if (
			iconBytes.length === 0 ||
			iconBytes.length > MAX_ICON_BYTES ||
			!isPng(iconBytes)
		) {
			throw new Error(`${id}: icon.png must be a non-empty PNG under 2 MiB`);
		}
	} else if (existsSync(sourceIcon)) {
		console.warn(
			`${id}: icon.png exists but the manifest does not declare "icon": "icon.png"; not copied`,
		);
	}

	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });

	const written: string[] = [];
	writeFileSync(join(outDir, "provider.json"), readFileSync(manifestPath));
	written.push("provider.json");

	if (iconBytes) {
		writeFileSync(join(outDir, "icon.png"), iconBytes);
		written.push("icon.png");
	}

	if (manifest.engine.kind === "worker") {
		writeFileSync(join(outDir, "worker.mjs"), workerCode as string, "utf8");
		written.push("worker.mjs");
	} else if (existsSync(join(providerDir, "worker.ts"))) {
		console.warn(
			`${id}: engine is "acp" so worker.ts is ignored; the host runs the declared ACP command directly`,
		);
	}

	const actual = readdirSync(outDir).sort();
	const expected = [...written].sort();
	if (actual.join("\n") !== expected.join("\n")) {
		throw new Error(
			`${id}: unexpected files in dist/${id}: ${actual.join(", ")} (expected ${expected.join(", ")})`,
		);
	}
	const digestFiles = new Map<string, Buffer>(
		written.map((file) => [file, readFileSync(join(outDir, file))]),
	);
	return {
		kind: "built",
		id,
		version: manifest.version,
		files: written,
		digest: computeDigest(digestFiles),
	};
}

async function buildProvider(
	name: string,
	explicit: boolean,
): Promise<BuildOutcome> {
	return buildProviderDir(join(providersRoot, name), distRoot, explicit);
}

async function packBuiltProvider(outcome: {
	id: string;
	version: string;
	digest: string;
}): Promise<string> {
	const { packProvider } = await import(
		"../packages/agent-setup/src/provider-store/pack.ts"
	);
	mkdirSync(artifactsRoot, { recursive: true });
	const outFile = join(
		artifactsRoot,
		`${outcome.id}-${outcome.version}.pack.json`,
	);
	const packed = await packProvider(join(distRoot, outcome.id), { outFile });
	if (packed.signed) {
		throw new Error(`${outcome.id}: distribution pack must stay unsigned`);
	}
	if (packed.digest !== outcome.digest) {
		throw new Error(
			`${outcome.id}: pack digest ${packed.digest} does not match build digest ${outcome.digest}`,
		);
	}
	return packed.packPath;
}

const KIT_SKIP = new Set(["node_modules", "dist", "artifacts", ".turbo"]);

function copyKitTree(source: string, target: string): void {
	mkdirSync(target, { recursive: true });
	for (const entry of readdirSync(source, { withFileTypes: true })) {
		if (KIT_SKIP.has(entry.name)) continue;
		if (entry.name === "worker.mjs" || entry.name.endsWith(".tsbuildinfo"))
			continue;
		const from = join(source, entry.name);
		const to = join(target, entry.name);
		if (entry.isDirectory()) copyKitTree(from, to);
		else if (entry.isFile()) writeFileSync(to, readFileSync(from));
	}
}

const KIT_PACKAGE_JSON = `${JSON.stringify(
	{
		name: "paradev-provider-author-kit",
		version: "1.0.0",
		private: true,
		type: "module",
		workspaces: ["sdk", "example"],
		scripts: {
			build: "bun run build.ts --pack",
			test: "bun test",
			typecheck:
				"bun run --cwd sdk typecheck && bun run --cwd example typecheck",
		},
	},
	null,
	"\t",
)}\n`;

function writeAuthorKit(): string {
	const kitRoot = join(artifactsRoot, "provider-author-kit");
	rmSync(kitRoot, { recursive: true, force: true });
	copyKitTree(join(providersRoot, "sdk"), join(kitRoot, "sdk"));
	const exampleTarget = join(kitRoot, "example");
	copyKitTree(join(providersRoot, "example"), exampleTarget);
	rmSync(join(exampleTarget, "node_modules"), { recursive: true, force: true });
	const toolSource = readFileSync(
		join(providersRoot, "sdk", "tools", "build.ts"),
		"utf8",
	);
	writeFileSync(
		join(kitRoot, "build.ts"),
		toolSource.replaceAll("../src/", "./sdk/src/"),
	);
	writeFileSync(join(kitRoot, "package.json"), KIT_PACKAGE_JSON);
	writeFileSync(
		join(kitRoot, "README.md"),
		readFileSync(join(providersRoot, "README.md")),
	);
	return kitRoot;
}

function discoverNames(requested: string[]): string[] {
	if (requested.length) return requested;
	return readdirSync(providersRoot, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && !SKIP_DIRS.has(entry.name))
		.map((entry) => entry.name)
		.filter((name) => existsSync(join(providersRoot, name, "provider.json")))
		.sort();
}

async function main(): Promise<void> {
	const pack = process.argv.includes("--pack");
	const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
	if (process.argv.includes("--help") || process.argv.includes("-h")) {
		console.log(
			"Usage: bun run providers/build.ts [--pack] [provider-dir ...]",
		);
		console.log(
			"With no names, builds every providers/<dir> that has a provider.json.",
		);
		console.log(
			"Output: providers/dist/<manifest-id>/{provider.json,worker.mjs,icon.png?}",
		);
		console.log(
			"With --pack, also writes unsigned providers/artifacts/<id>-<version>.pack.json and the provider-author-kit.",
		);
		return;
	}
	const names = discoverNames(args);
	if (!names.length) {
		console.log(
			"No providers with a provider.json were found under providers/.",
		);
		return;
	}
	const explicit = args.length > 0;
	let failures = 0;
	let builtCount = 0;
	for (const name of names) {
		try {
			const outcome = await buildProvider(name, explicit);
			if (outcome.kind === "skipped") {
				console.warn(`skip ${outcome.name}: ${outcome.reason}`);
			} else {
				builtCount += 1;
				console.log(
					`built ${outcome.id}@${outcome.version}: providers/dist/${outcome.id} (${outcome.files.join(", ")}) digest ${outcome.digest}`,
				);
				if (pack) {
					const packPath = await packBuiltProvider(outcome);
					console.log(
						`packed ${outcome.id}@${outcome.version}: ${packPath} digest ${outcome.digest} (unsigned)`,
					);
				}
			}
		} catch (error) {
			failures += 1;
			console.error(
				`failed ${name}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	if (pack && builtCount > 0 && failures === 0) {
		console.log(`author kit: ${writeAuthorKit()}`);
	}
	if (failures) process.exit(1);
}

if (import.meta.main) {
	await main();
}
