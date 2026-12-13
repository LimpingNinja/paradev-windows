import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fail } from "./errors";
import {
	compareVersions,
	isDigest,
	parsePack,
	sha256Hex,
	stripBom,
} from "./package";
import {
	type InstalledProvider,
	resolvePackageTrust,
	stageVerifiedPackage,
} from "./store";
import {
	keyIdForPublicKey,
	publicKeyPemForPrivate,
	readTrustRoots,
	signBytes,
	type TrustRoots,
	verifySignedBytes,
} from "./trust";

export interface ProviderCatalogEntry {
	id: string;
	version: string;
	digest: string;
	pack: string;
	size?: number;
	publisher?: string;
	label?: string;
	description?: string;
}

export interface ProviderCatalog {
	format: 1;
	publisher: string;
	generatedAt: string;
	expiresAt: string;
	entries: ProviderCatalogEntry[];
	signature: { keyId: string; signature: string };
}

export type ProviderFetch = (url: string) => Promise<{
	ok: boolean;
	status: number;
	arrayBuffer: () => Promise<ArrayBuffer>;
	headers?: { get: (name: string) => string | null };
}>;

const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const MAX_PACK_BYTES = 256 * 1024 * 1024;

function canonicalEntry(entry: ProviderCatalogEntry): Record<string, unknown> {
	const out: Record<string, unknown> = {
		id: entry.id,
		version: entry.version,
		digest: entry.digest,
		pack: entry.pack,
	};
	if (entry.size !== undefined) out.size = entry.size;
	if (entry.publisher !== undefined) out.publisher = entry.publisher;
	if (entry.label !== undefined) out.label = entry.label;
	if (entry.description !== undefined) out.description = entry.description;
	return out;
}

export function catalogMessage(
	catalog: Omit<ProviderCatalog, "signature">,
): string {
	const entries = [...catalog.entries]
		.sort(
			(a, b) =>
				a.id.localeCompare(b.id) ||
				compareVersions(a.version, b.version) ||
				a.digest.localeCompare(b.digest),
		)
		.map(canonicalEntry);
	const body = JSON.stringify({
		format: 1,
		publisher: catalog.publisher,
		generatedAt: catalog.generatedAt,
		expiresAt: catalog.expiresAt,
		entries,
	});
	return `paradev-provider-catalog-v1\n${catalog.publisher}\n${catalog.expiresAt}\n${sha256Hex(body)}\n`;
}

export function createProviderCatalog(input: {
	publisher: string;
	entries: ProviderCatalogEntry[];
	expiresAt: string;
	generatedAt?: string;
	privateKeyPem: string;
}): ProviderCatalog {
	const unsigned = {
		format: 1 as const,
		publisher: input.publisher,
		generatedAt: input.generatedAt ?? new Date().toISOString(),
		expiresAt: input.expiresAt,
		entries: input.entries,
	};
	return {
		...unsigned,
		signature: {
			keyId: keyIdForPublicKey(publicKeyPemForPrivate(input.privateKeyPem)),
			signature: signBytes(catalogMessage(unsigned), input.privateKeyPem),
		},
	};
}

function assertEntry(entry: unknown): ProviderCatalogEntry {
	const e = entry as Partial<ProviderCatalogEntry> | null;
	if (
		!e ||
		typeof e.id !== "string" ||
		typeof e.version !== "string" ||
		typeof e.digest !== "string" ||
		!isDigest(e.digest) ||
		typeof e.pack !== "string" ||
		!e.pack ||
		e.pack.length > 2048 ||
		(e.size !== undefined &&
			(typeof e.size !== "number" || !Number.isInteger(e.size) || e.size < 0))
	) {
		throw fail("invalid-catalog", "Catalog holds a malformed entry.");
	}
	return e as ProviderCatalogEntry;
}

export function parseProviderCatalog(raw: unknown): ProviderCatalog {
	const catalog = raw as Partial<ProviderCatalog> | null;
	if (
		!catalog ||
		catalog.format !== 1 ||
		typeof catalog.publisher !== "string" ||
		typeof catalog.generatedAt !== "string" ||
		typeof catalog.expiresAt !== "string" ||
		!Array.isArray(catalog.entries) ||
		!catalog.signature ||
		typeof catalog.signature.keyId !== "string" ||
		typeof catalog.signature.signature !== "string"
	) {
		throw fail("invalid-catalog", "Provider catalog is malformed.");
	}
	return {
		format: 1,
		publisher: catalog.publisher,
		generatedAt: catalog.generatedAt,
		expiresAt: catalog.expiresAt,
		entries: catalog.entries.map(assertEntry),
		signature: catalog.signature,
	};
}

export function verifyProviderCatalog(
	raw: unknown,
	options: { home?: string; now?: Date; roots?: TrustRoots } = {},
): ProviderCatalog {
	const catalog = parseProviderCatalog(raw);
	const expires = Date.parse(catalog.expiresAt);
	if (Number.isNaN(expires)) {
		throw fail("invalid-catalog", "Catalog expiresAt is not a date.");
	}
	const now = options.now ?? new Date();
	if (expires <= now.getTime()) {
		throw fail(
			"expired-catalog",
			`Provider catalog from ${catalog.publisher} expired at ${catalog.expiresAt}.`,
		);
	}
	verifySignedBytes({
		publisher: catalog.publisher,
		keyId: catalog.signature.keyId,
		signature: catalog.signature.signature,
		message: catalogMessage(catalog),
		roots: options.roots ?? readTrustRoots(options.home),
	});
	return catalog;
}

function isUrl(value: string): boolean {
	return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value);
}

async function fetchBytes(
	source: string,
	maxBytes: number,
	fetchImpl?: ProviderFetch,
): Promise<Buffer> {
	if (source.startsWith("file://")) {
		return fs.readFileSync(fileURLToPath(source));
	}
	if (!isUrl(source)) return fs.readFileSync(path.resolve(source));
	const url = new URL(source);
	const localHttp =
		url.hostname === "localhost" ||
		url.hostname === "127.0.0.1" ||
		url.hostname === "::1";
	if (url.protocol !== "https:" && !(url.protocol === "http:" && localHttp)) {
		throw fail(
			"download-failed",
			`Refusing to download a provider over ${url.protocol}. Use https, a local file, or a signed offline bundle.`,
		);
	}
	const doFetch: ProviderFetch =
		fetchImpl ?? ((u) => fetch(u) as ReturnType<ProviderFetch>);
	let response: Awaited<ReturnType<ProviderFetch>>;
	try {
		response = await doFetch(source);
	} catch (error) {
		throw fail(
			"download-failed",
			`Could not download ${source}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (!response.ok) {
		throw fail(
			"download-failed",
			`Download of ${source} failed with HTTP ${response.status}.`,
		);
	}
	const declared = Number(response.headers?.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > maxBytes) {
		throw fail("download-failed", `Download from ${source} is too large.`);
	}
	const bytes = Buffer.from(await response.arrayBuffer());
	if (bytes.length > maxBytes) {
		throw fail("download-failed", `Download from ${source} is too large.`);
	}
	return bytes;
}

export async function fetchProviderCatalog(
	source: string,
	options: {
		home?: string;
		fetchImpl?: ProviderFetch;
		now?: Date;
	} = {},
): Promise<ProviderCatalog> {
	const bytes = await fetchBytes(source, MAX_CATALOG_BYTES, options.fetchImpl);
	let raw: unknown;
	try {
		raw = JSON.parse(stripBom(bytes.toString("utf8")));
	} catch (error) {
		throw fail(
			"invalid-catalog",
			`Catalog at ${source} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return verifyProviderCatalog(raw, options);
}

function resolvePackSource(catalogSource: string, pack: string): string {
	if (isUrl(pack)) return pack;
	if (catalogSource.startsWith("file://")) {
		return path.resolve(path.dirname(fileURLToPath(catalogSource)), pack);
	}
	if (isUrl(catalogSource)) return new URL(pack, catalogSource).toString();
	return path.resolve(path.dirname(path.resolve(catalogSource)), pack);
}

export function selectCatalogEntry(
	catalog: ProviderCatalog,
	input: { id: string; version?: string; digest?: string },
): ProviderCatalogEntry {
	const matches = catalog.entries.filter((entry) => entry.id === input.id);
	if (matches.length === 0) {
		throw fail(
			"not-found",
			`Catalog from ${catalog.publisher} has no provider "${input.id}".`,
		);
	}
	if (input.digest) {
		const entry = matches.find((e) => e.digest === input.digest);
		if (!entry) {
			throw fail(
				"not-found",
				`Catalog has no "${input.id}" with digest ${input.digest}.`,
			);
		}
		return entry;
	}
	if (input.version) {
		const entry = matches.find((e) => e.version === input.version);
		if (!entry) {
			throw fail(
				"not-found",
				`Catalog has no "${input.id}" version ${input.version}.`,
			);
		}
		return entry;
	}
	return [...matches].sort((a, b) =>
		compareVersions(b.version, a.version),
	)[0] as ProviderCatalogEntry;
}

export interface ProviderCatalogPreview {
	publisher: string;
	generatedAt: string;
	expiresAt: string;
	trusted: boolean;
	keyId: string;
	entries: ProviderCatalogEntry[];
}

// Inspection only: with no local root for the publisher the entries come
// back marked untrusted, because nothing here stages or runs them. Staging
// always requires full verification in stageProviderFromCatalog.
export async function previewProviderCatalog(
	source: string,
	options: {
		home?: string;
		fetchImpl?: ProviderFetch;
		now?: Date;
	} = {},
): Promise<ProviderCatalogPreview> {
	const bytes = await fetchBytes(source, MAX_CATALOG_BYTES, options.fetchImpl);
	let raw: unknown;
	try {
		raw = JSON.parse(stripBom(bytes.toString("utf8")));
	} catch (error) {
		throw fail(
			"invalid-catalog",
			`Catalog at ${source} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const catalog = parseProviderCatalog(raw);
	const expires = Date.parse(catalog.expiresAt);
	if (Number.isNaN(expires)) {
		throw fail("invalid-catalog", "Catalog expiresAt is not a date.");
	}
	if (expires <= (options.now ?? new Date()).getTime()) {
		throw fail(
			"expired-catalog",
			`Provider catalog from ${catalog.publisher} expired at ${catalog.expiresAt}.`,
		);
	}
	const roots = readTrustRoots(options.home);
	const held = roots.keys.some(
		(k) =>
			k.publisher === catalog.publisher && k.keyId === catalog.signature.keyId,
	);
	if (held) {
		verifyProviderCatalog(catalog, { ...options, roots });
	}
	return {
		publisher: catalog.publisher,
		generatedAt: catalog.generatedAt,
		expiresAt: catalog.expiresAt,
		trusted: held,
		keyId: catalog.signature.keyId,
		entries: catalog.entries,
	};
}

export async function stageProviderFromCatalog(
	input: {
		catalog: string;
		id: string;
		version?: string;
		digest?: string;
	},
	options: {
		home?: string;
		fetchImpl?: ProviderFetch;
		now?: Date;
	} = {},
): Promise<InstalledProvider> {
	const catalog = await fetchProviderCatalog(input.catalog, options);
	const entry = selectCatalogEntry(catalog, input);
	const packSource = resolvePackSource(input.catalog, entry.pack);
	if (
		/^https?:\/\//i.test(input.catalog) &&
		!/^https?:\/\//i.test(packSource)
	) {
		throw fail(
			"invalid-catalog",
			"Network catalogs must use network packages.",
		);
	}
	const bytes = await fetchBytes(packSource, MAX_PACK_BYTES, options.fetchImpl);
	if (entry.size !== undefined && bytes.length !== entry.size) {
		throw fail(
			"digest-mismatch",
			`Pack for ${entry.id}@${entry.version} is ${bytes.length} bytes, but the catalog records ${entry.size}.`,
		);
	}
	const pkg = parsePack(bytes);
	if (pkg.digest !== entry.digest) {
		throw fail(
			"digest-mismatch",
			`Pack for ${entry.id}@${entry.version} hashes to ${pkg.digest}, but the catalog records ${entry.digest}.`,
		);
	}
	if (
		pkg.manifest.id !== entry.id ||
		pkg.manifest.version !== entry.version ||
		(entry.publisher !== undefined &&
			pkg.manifest.publisher !== entry.publisher)
	) {
		throw fail(
			"digest-mismatch",
			`Pack manifest ${pkg.manifest.id}@${pkg.manifest.version} from ${pkg.manifest.publisher} does not match catalog entry ${entry.id}@${entry.version}.`,
		);
	}
	const trust = resolvePackageTrust(pkg, {
		home: options.home,
		source: "catalog",
	});
	return stageVerifiedPackage(
		pkg,
		{ home: options.home, source: "catalog" },
		trust,
	);
}
