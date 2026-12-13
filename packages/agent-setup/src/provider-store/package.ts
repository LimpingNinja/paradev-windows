import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_TERMINAL_AGENTS } from "@superset/shared/agent-command";
import {
	type ProviderManifest,
	providerManifestSchema,
} from "@superset/shared/chat-providers";
import { fail } from "./errors";

export const MANIFEST_FILE = "provider.json";
export const SIGNATURE_FILE = "provider.sig.json";
export const MAX_FILES = 2000;
export const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_PATH_CHARS = 240;

const NATIVE_EXTENSIONS = new Set([
	".exe",
	".dll",
	".so",
	".dylib",
	".node",
	".com",
	".msi",
	".bat",
	".cmd",
]);

const RESERVED_CLAIMS: Record<string, { id: string; publisher: string }> = {
	"muse-msp": { id: "muse", publisher: "paradev" },
	"devin-acp": { id: "devin", publisher: "paradev" },
};

const BUILTIN_TERMINAL_IDS: ReadonlySet<string> = new Set(
	BUILTIN_TERMINAL_AGENTS.map((agent) => agent.id),
);

// Preset ids and harness keys the host already runs as built-in chats, so an
// installed package with one would be filtered out and never launch.
const BUILTIN_CHAT_IDS = new Set([
	"claude",
	"codex",
	"agy",
	"opencode",
	"pi",
	"pdev",
]);
const BUILTIN_CHAT_HARNESSES = new Set([
	"claude-acp",
	"codex-acp",
	"gemini-acp",
	"agy-acp",
	"opencode-acp",
	"pi-acp",
	"pdev-acp",
	"claude-code",
	"codex",
]);

export function stripBom(text: string): string {
	return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

export interface ProviderPackageFile {
	path: string;
	size: number;
	sha256: string;
}

export interface VerifiedPackage {
	manifest: ProviderManifest;
	digest: string;
	files: Map<string, Buffer>;
	fileList: ProviderPackageFile[];
}

export function sha256Hex(data: Buffer | string): string {
	return createHash("sha256").update(data).digest("hex");
}

export function digestHex(digest: string): string {
	return digest.startsWith("sha256:") ? digest.slice("sha256:".length) : digest;
}

export function isDigest(value: string): boolean {
	return /^sha256:[0-9a-f]{64}$/.test(value);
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

export function compareVersions(a: string, b: string): number {
	const left = a.split(".").map((part) => Number(part) || 0);
	const right = b.split(".").map((part) => Number(part) || 0);
	for (let i = 0; i < 3; i++) {
		const diff = (left[i] ?? 0) - (right[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

export function assertRelativePath(entry: string): void {
	if (
		!entry ||
		entry.length > MAX_PATH_CHARS ||
		entry.includes("\\") ||
		entry.includes("\0") ||
		entry.startsWith("/") ||
		/^[a-zA-Z]:/.test(entry) ||
		entry
			.split("/")
			.some((part) => part === "" || part === "." || part === "..")
	) {
		throw fail(
			"invalid-package",
			`Refusing package path "${entry}": paths must be relative, use "/", and stay inside the package.`,
		);
	}
}

export function assertReservedIdentity(manifest: ProviderManifest): void {
	if (
		BUILTIN_CHAT_IDS.has(manifest.id) ||
		BUILTIN_CHAT_HARNESSES.has(manifest.harness)
	) {
		throw fail(
			"reserved-identity",
			`Provider "${manifest.id}" claims built-in identity "${BUILTIN_CHAT_IDS.has(manifest.id) ? manifest.id : manifest.harness}", which the host already runs, so it cannot be installed as a package. Pick a publisher-owned id and harness.`,
		);
	}
	if (
		BUILTIN_TERMINAL_IDS.has(manifest.id) &&
		manifest.publisher !== "paradev"
	) {
		throw fail(
			"reserved-identity",
			`Provider id "${manifest.id}" is a built-in agent name, so only publisher paradev can ship a package with it. Pick a publisher-owned id.`,
		);
	}
	const claim = RESERVED_CLAIMS[manifest.harness];
	if (
		claim &&
		(manifest.id !== claim.id || manifest.publisher !== claim.publisher)
	) {
		throw fail(
			"reserved-identity",
			`Harness "${manifest.harness}" can only be claimed by ${claim.id} from publisher ${claim.publisher}.`,
		);
	}
	for (const [harness, owner] of Object.entries(RESERVED_CLAIMS)) {
		if (
			manifest.id === owner.id &&
			(manifest.publisher !== owner.publisher || manifest.harness !== harness)
		) {
			throw fail(
				"reserved-identity",
				`Provider "${owner.id}" can only be published by ${owner.publisher} for harness ${harness}.`,
			);
		}
	}
}

export function validateFileSet(files: ReadonlyMap<string, Buffer>): void {
	if (files.size === 0 || files.size > MAX_FILES) {
		throw fail(
			"invalid-package",
			`A provider package must hold between 1 and ${MAX_FILES} files, not ${files.size}.`,
		);
	}
	let total = 0;
	const folded = new Map<string, string>();
	for (const [entry, data] of files) {
		assertRelativePath(entry);
		const lower = entry.toLowerCase();
		const seen = folded.get(lower);
		if (seen && seen !== entry) {
			throw fail(
				"invalid-package",
				`Package paths "${seen}" and "${entry}" differ only by case, so they collide on this filesystem.`,
			);
		}
		folded.set(lower, entry);
		if (data.length > MAX_FILE_BYTES) {
			throw fail(
				"invalid-package",
				`Package file "${entry}" is larger than ${MAX_FILE_BYTES} bytes.`,
			);
		}
		total += data.length;
		if (total > MAX_TOTAL_BYTES) {
			throw fail(
				"invalid-package",
				`Package is larger than ${MAX_TOTAL_BYTES} bytes.`,
			);
		}
		if (NATIVE_EXTENSIONS.has(path.posix.extname(entry).toLowerCase())) {
			throw fail(
				"invalid-package",
				`Package file "${entry}" is a native binary, so this portable package format cannot carry it.`,
			);
		}
	}
	if (!files.has(MANIFEST_FILE)) {
		throw fail(
			"invalid-manifest",
			`Package has no ${MANIFEST_FILE} at its root.`,
		);
	}
}

export function parseManifest(
	files: ReadonlyMap<string, Buffer>,
): ProviderManifest {
	const raw = files.get(MANIFEST_FILE);
	if (!raw) {
		throw fail("invalid-manifest", `Package has no ${MANIFEST_FILE}.`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(raw.toString("utf8")));
	} catch (error) {
		throw fail(
			"invalid-manifest",
			`${MANIFEST_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const result = providerManifestSchema.safeParse(parsed);
	if (!result.success) {
		throw fail(
			"invalid-manifest",
			`${MANIFEST_FILE} is invalid: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
		);
	}
	return result.data;
}

export function verifyFileSet(
	files: ReadonlyMap<string, Buffer>,
): VerifiedPackage {
	validateFileSet(files);
	const manifest = parseManifest(files);
	assertReservedIdentity(manifest);
	if (manifest.engine.kind === "worker" && !files.has(manifest.engine.entry)) {
		throw fail(
			"invalid-package",
			`Worker provider "${manifest.id}" has no ${manifest.engine.entry} at its root.`,
		);
	}
	if (manifest.icon && !files.has(manifest.icon)) {
		throw fail(
			"invalid-package",
			`Provider "${manifest.id}" declares ${manifest.icon} but the package has no such file.`,
		);
	}
	if (manifest.icon) {
		const icon = files.get(manifest.icon) ?? Buffer.alloc(0);
		const pngSignature = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		if (
			icon.length === 0 ||
			icon.length > 2 * 1024 * 1024 ||
			!icon.subarray(0, pngSignature.length).equals(pngSignature)
		) {
			throw fail(
				"invalid-package",
				`Provider "${manifest.id}" icon.png must be a non-empty PNG under 2 MiB.`,
			);
		}
	}
	const buffers = new Map<string, Buffer>();
	for (const [entry, data] of files) buffers.set(entry, Buffer.from(data));
	return {
		manifest,
		digest: computeDigest(buffers),
		files: buffers,
		fileList: [...buffers.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([entry, data]) => ({
				path: entry,
				size: data.length,
				sha256: sha256Hex(data),
			})),
	};
}

export function collectDirectory(directory: string): Map<string, Buffer> {
	const root = path.resolve(directory);
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(root);
	} catch {
		throw fail("not-found", `No provider directory at ${root}.`);
	}
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw fail("invalid-package", `${root} is not a provider directory.`);
	}
	const files = new Map<string, Buffer>();
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			const rel = path.relative(root, full).split(path.sep).join("/");
			const entryStat = fs.lstatSync(full);
			if (entryStat.isSymbolicLink()) {
				throw fail(
					"invalid-package",
					`Package entry "${rel}" is a link, so it cannot be staged.`,
				);
			}
			if (entryStat.isDirectory()) {
				walk(full);
			} else if (entryStat.isFile()) {
				if (files.size >= MAX_FILES) {
					throw fail(
						"invalid-package",
						`Package holds more than ${MAX_FILES} files.`,
					);
				}
				files.set(rel, fs.readFileSync(full));
			} else {
				throw fail(
					"invalid-package",
					`Package entry "${rel}" is not a regular file.`,
				);
			}
		}
	};
	walk(root);
	return files;
}

export function verifyProviderDirectory(directory: string): VerifiedPackage {
	return verifyFileSet(collectDirectory(directory));
}

export interface ProviderPack {
	format: 1;
	digest: string;
	files: { path: string; size: number; sha256: string; data: string }[];
}

export function serializePack(pkg: VerifiedPackage): Buffer {
	const pack: ProviderPack = {
		format: 1,
		digest: pkg.digest,
		files: pkg.fileList.map((file) => ({
			path: file.path,
			size: file.size,
			sha256: file.sha256,
			data: (pkg.files.get(file.path) ?? Buffer.alloc(0)).toString("base64"),
		})),
	};
	return Buffer.from(`${JSON.stringify(pack)}\n`, "utf8");
}

export function parsePack(bytes: Buffer): VerifiedPackage {
	if (bytes.length > MAX_TOTAL_BYTES * 2) {
		throw fail("invalid-pack", "Provider pack is too large.");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(bytes.toString("utf8")));
	} catch (error) {
		throw fail(
			"invalid-pack",
			`Provider pack is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const pack = parsed as Partial<ProviderPack> | null;
	if (
		!pack ||
		pack.format !== 1 ||
		typeof pack.digest !== "string" ||
		!isDigest(pack.digest) ||
		!Array.isArray(pack.files)
	) {
		throw fail(
			"invalid-pack",
			"Provider pack has no valid format, digest, or file list.",
		);
	}
	const files = new Map<string, Buffer>();
	for (const file of pack.files) {
		if (
			!file ||
			typeof file.path !== "string" ||
			typeof file.size !== "number" ||
			typeof file.sha256 !== "string" ||
			typeof file.data !== "string"
		) {
			throw fail("invalid-pack", "Provider pack holds a malformed file entry.");
		}
		if (files.has(file.path)) {
			throw fail("invalid-pack", `Provider pack repeats "${file.path}".`);
		}
		const data = Buffer.from(file.data, "base64");
		if (data.length !== file.size || sha256Hex(data) !== file.sha256) {
			throw fail(
				"digest-mismatch",
				`Pack file "${file.path}" does not match its recorded size or hash.`,
			);
		}
		files.set(file.path, data);
	}
	const verified = verifyFileSet(files);
	if (verified.digest !== pack.digest) {
		throw fail(
			"digest-mismatch",
			`Pack digest ${pack.digest} does not match its contents (${verified.digest}).`,
		);
	}
	return verified;
}
