import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	assertSelfContainedBundle,
	computeDigest,
	type ProviderManifest,
	parseProviderManifest,
	serializeProviderPack,
} from "../src/index";

declare const Bun:
	| {
			build: (options: {
				entrypoints: string[];
				target: "node";
				format: "esm";
				minify: boolean;
				external: string[];
			}) => Promise<{
				success: boolean;
				outputs: { text: () => Promise<string> }[];
				logs: { message: string }[];
			}>;
	  }
	| undefined;

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = existsSync(join(here, "sdk", "src", "index.ts"))
	? here
	: resolve(here, "..", "..");
const distRoot = join(kitRoot, "dist");
const artifactsRoot = join(kitRoot, "artifacts");
const SKIP_DIRS = new Set(["sdk", "dist", "artifacts", "tools"]);
const PNG_SIGNATURE = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const MAX_ICON_BYTES = 2 * 1024 * 1024;

type Outcome =
	| {
			kind: "built";
			id: string;
			version: string;
			files: string[];
			digest: string;
	  }
	| { kind: "skipped"; name: string; reason: string };

function readManifest(providerDir: string): ProviderManifest {
	const raw = readFileSync(join(providerDir, "provider.json"), "utf8");
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
	} catch (error) {
		throw new Error(
			`provider.json: invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return parseProviderManifest(parsed);
}

async function buildWorkerBundle(
	providerDir: string,
	id: string,
): Promise<string> {
	if (typeof Bun === "undefined" || typeof Bun.build !== "function") {
		throw new Error("build.ts must run with Bun: bun run build.ts [name...]");
	}
	let result: {
		success: boolean;
		outputs: { text: () => Promise<string> }[];
		logs: { message: string }[];
	};
	try {
		result = await Bun.build({
			entrypoints: [join(providerDir, "worker.ts")],
			target: "node",
			format: "esm",
			minify: false,
			external: [],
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
		throw new Error(
			`${id}: bun build failed:\n${result.logs.map((log) => log.message).join("\n")}`,
		);
	}
	const output = result.outputs[0];
	if (!output) throw new Error(`${id}: bun build produced no output`);
	const code = await output.text();
	assertSelfContainedBundle(code, id);
	return code;
}

async function buildProviderDir(
	providerDir: string,
	explicit: boolean,
): Promise<Outcome> {
	const name = providerDir.split(/[\\/]/).filter(Boolean).pop() ?? providerDir;
	if (!existsSync(providerDir) || !statSync(providerDir).isDirectory()) {
		throw new Error(`${name}: no provider directory at ${providerDir}`);
	}
	if (!existsSync(join(providerDir, "provider.json"))) {
		if (explicit) throw new Error(`${name}: provider.json is missing`);
		return { kind: "skipped", name, reason: "no provider.json yet" };
	}
	const manifest = readManifest(providerDir);
	const id = manifest.id;
	if (
		manifest.engine.kind === "worker" &&
		!existsSync(join(providerDir, "worker.ts"))
	) {
		const reason = "worker engine declared but worker.ts is missing";
		if (explicit) throw new Error(`${name}: ${reason}`);
		return { kind: "skipped", name, reason };
	}
	const outDir = resolve(distRoot, id);
	if (
		!outDir.startsWith(`${resolve(distRoot)}\\`) &&
		!outDir.startsWith(`${resolve(distRoot)}/`)
	) {
		throw new Error(`${id}: output path escapes the dist root`);
	}

	let workerCode: string | null = null;
	if (manifest.engine.kind === "worker") {
		workerCode = await buildWorkerBundle(providerDir, id);
	}
	let iconBytes: Buffer | null = null;
	if (manifest.icon) {
		const sourceIcon = join(providerDir, "icon.png");
		if (!existsSync(sourceIcon)) {
			throw new Error(
				`${id}: manifest declares icon.png but icon.png is missing`,
			);
		}
		iconBytes = readFileSync(sourceIcon);
		if (
			iconBytes.length === 0 ||
			iconBytes.length > MAX_ICON_BYTES ||
			!iconBytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
		) {
			throw new Error(`${id}: icon.png must be a non-empty PNG under 2 MiB`);
		}
	}

	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });
	const written: string[] = [];
	writeFileSync(
		join(outDir, "provider.json"),
		readFileSync(join(providerDir, "provider.json")),
	);
	written.push("provider.json");
	if (iconBytes) {
		writeFileSync(join(outDir, "icon.png"), iconBytes);
		written.push("icon.png");
	}
	if (manifest.engine.kind === "worker") {
		writeFileSync(join(outDir, "worker.mjs"), workerCode as string, "utf8");
		written.push("worker.mjs");
	}
	const actual = readdirSync(outDir).sort();
	if (actual.join("\n") !== [...written].sort().join("\n")) {
		throw new Error(
			`${id}: unexpected files in dist/${id}: ${actual.join(", ")}`,
		);
	}
	const files = new Map<string, Buffer>(
		written.map((file) => [file, readFileSync(join(outDir, file))]),
	);
	return {
		kind: "built",
		id,
		version: manifest.version,
		files: written,
		digest: computeDigest(files),
	};
}

function packBuilt(outcome: {
	id: string;
	version: string;
	digest: string;
}): string {
	mkdirSync(artifactsRoot, { recursive: true });
	const outDir = join(distRoot, outcome.id);
	const files = new Map<string, Buffer>(
		readdirSync(outDir).map((file) => [file, readFileSync(join(outDir, file))]),
	);
	const bytes = serializeProviderPack(files);
	const parsed = JSON.parse(bytes.toString("utf8")) as { digest: string };
	if (parsed.digest !== outcome.digest) {
		throw new Error(
			`${outcome.id}: pack digest ${parsed.digest} does not match build digest ${outcome.digest}`,
		);
	}
	const outFile = join(
		artifactsRoot,
		`${outcome.id}-${outcome.version}.pack.json`,
	);
	writeFileSync(outFile, bytes);
	return outFile;
}

function discoverNames(requested: string[]): string[] {
	if (requested.length) return requested;
	return readdirSync(kitRoot, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && !SKIP_DIRS.has(entry.name))
		.map((entry) => entry.name)
		.filter((name) => existsSync(join(kitRoot, name, "provider.json")))
		.sort();
}

async function main(): Promise<void> {
	const pack = process.argv.includes("--pack");
	const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
	if (process.argv.includes("--help") || process.argv.includes("-h")) {
		console.log("Usage: bun run build.ts [--pack] [provider-dir ...]");
		console.log(
			"Builds each provider folder into dist/<id> and, with --pack, unsigned artifacts/<id>-<version>.pack.json.",
		);
		return;
	}
	const names = discoverNames(args);
	if (!names.length) {
		console.log("No providers with a provider.json were found.");
		return;
	}
	const explicit = args.length > 0;
	let failures = 0;
	for (const name of names) {
		try {
			const outcome = await buildProviderDir(join(kitRoot, name), explicit);
			if (outcome.kind === "skipped") {
				console.warn(`skip ${outcome.name}: ${outcome.reason}`);
			} else {
				console.log(
					`built ${outcome.id}@${outcome.version}: dist/${outcome.id} (${outcome.files.join(", ")}) digest ${outcome.digest}`,
				);
				if (pack)
					console.log(
						`packed ${outcome.id}@${outcome.version}: ${packBuilt(outcome)} (unsigned)`,
					);
			}
		} catch (error) {
			failures += 1;
			console.error(
				`failed ${name}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	if (failures) process.exit(1);
}

if (import.meta.main) {
	await main();
}
