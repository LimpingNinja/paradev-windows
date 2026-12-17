import {
	createPrivateKey,
	createPublicKey,
	sign as cryptoSign,
	verify as cryptoVerify,
	generateKeyPairSync,
	type KeyObject,
} from "node:crypto";
import fs from "node:fs";
import type { ProviderManifest } from "@superset/shared/chat-providers";
import { fail } from "./errors";
import { atomicWriteJson, trustRootsFile, withStoreLock } from "./ledger";
import { isDigest, SIGNATURE_FILE, sha256Hex, stripBom } from "./package";

export interface TrustRootKey {
	publisher: string;
	keyId: string;
	publicKeyPem: string;
	addedAt: string;
}

export interface TrustRoots {
	format: 1;
	keys: TrustRootKey[];
	revokedDigests: string[];
	revokedKeyIds: string[];
}

export interface ProviderSignature {
	format: 1;
	publisher: string;
	keyId: string;
	digest: string;
	signature: string;
}

export function emptyTrustRoots(): TrustRoots {
	return { format: 1, keys: [], revokedDigests: [], revokedKeyIds: [] };
}

export function keyIdForPublicKey(publicKeyPem: string): string {
	const key = parsePublicKey(publicKeyPem);
	const der = key.export({ type: "spki", format: "der" });
	return sha256Hex(Buffer.from(der));
}

export function normalizePem(pem: string): string {
	return stripBom(pem).trim();
}

function parsePublicKey(publicKeyPem: string): KeyObject {
	let key: KeyObject;
	try {
		key = createPublicKey(normalizePem(publicKeyPem));
	} catch (error) {
		throw fail(
			"signature-invalid",
			`Trust key is not a valid public key: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (key.asymmetricKeyType !== "ed25519") {
		throw fail(
			"signature-invalid",
			"Provider trust keys must be Ed25519 keys.",
		);
	}
	return key;
}

export function generateProviderSigningKey(): {
	publicKeyPem: string;
	privateKeyPem: string;
	keyId: string;
} {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const publicKeyPem = publicKey
		.export({ type: "spki", format: "pem" })
		.toString();
	const privateKeyPem = privateKey
		.export({ type: "pkcs8", format: "pem" })
		.toString();
	return {
		publicKeyPem,
		privateKeyPem,
		keyId: keyIdForPublicKey(publicKeyPem),
	};
}

export function readTrustRoots(home?: string): TrustRoots {
	const file = trustRootsFile(home);
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return emptyTrustRoots();
		}
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(raw));
	} catch (error) {
		throw fail(
			"corrupt-store",
			`${file} is not readable JSON, so no signed provider can be trusted: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const roots = parsed as Partial<TrustRoots> | null;
	if (!roots || roots.format !== 1 || !Array.isArray(roots.keys)) {
		throw fail("corrupt-store", `${file} has no valid trust root list.`);
	}
	return {
		format: 1,
		keys: roots.keys.filter(
			(k): k is TrustRootKey =>
				Boolean(k) &&
				typeof k?.publisher === "string" &&
				typeof k?.keyId === "string" &&
				typeof k?.publicKeyPem === "string",
		),
		revokedDigests: Array.isArray(roots.revokedDigests)
			? roots.revokedDigests.filter((d): d is string => typeof d === "string")
			: [],
		revokedKeyIds: Array.isArray(roots.revokedKeyIds)
			? roots.revokedKeyIds.filter((d): d is string => typeof d === "string")
			: [],
	};
}

export function tryReadTrustRoots(home?: string): TrustRoots | null {
	try {
		return readTrustRoots(home);
	} catch {
		return null;
	}
}

export async function addTrustRoot(
	input: { publisher: string; publicKeyPem: string },
	home?: string,
): Promise<TrustRootKey> {
	const keyId = keyIdForPublicKey(input.publicKeyPem);
	return withStoreLock(home, () => {
		const roots = readTrustRoots(home);
		const existing = roots.keys.find(
			(k) => k.publisher === input.publisher && k.keyId === keyId,
		);
		if (existing) return existing;
		const key: TrustRootKey = {
			publisher: input.publisher,
			keyId,
			publicKeyPem: input.publicKeyPem,
			addedAt: new Date().toISOString(),
		};
		roots.keys.push(key);
		roots.revokedKeyIds = roots.revokedKeyIds.filter((id) => id !== keyId);
		atomicWriteJson(trustRootsFile(home), roots);
		return key;
	});
}

export async function removeTrustRoot(
	input: { publisher: string; keyId: string },
	home?: string,
): Promise<void> {
	await withStoreLock(home, () => {
		const roots = readTrustRoots(home);
		const before = roots.keys.length;
		roots.keys = roots.keys.filter(
			(k) => !(k.publisher === input.publisher && k.keyId === input.keyId),
		);
		if (roots.keys.length === before) {
			throw fail(
				"not-found",
				`No trust root ${input.keyId} for publisher ${input.publisher}.`,
			);
		}
		atomicWriteJson(trustRootsFile(home), roots);
	});
}

export async function revokeProviderDigest(
	digest: string,
	home?: string,
): Promise<void> {
	if (!isDigest(digest)) {
		throw fail("digest-mismatch", `"${digest}" is not a sha256 digest.`);
	}
	await withStoreLock(home, () => {
		const roots = readTrustRoots(home);
		if (!roots.revokedDigests.includes(digest)) {
			roots.revokedDigests.push(digest);
			atomicWriteJson(trustRootsFile(home), roots);
		}
	});
}

export function signatureMessage(
	manifest: ProviderManifest,
	digest: string,
): string {
	return `paradev-provider-v1\n${manifest.publisher}\n${manifest.id}\n${manifest.version}\n${digest}\n`;
}

export function signProviderPackage(
	manifest: ProviderManifest,
	digest: string,
	privateKeyPem: string,
): ProviderSignature {
	const signature = cryptoSign(
		null,
		Buffer.from(signatureMessage(manifest, digest), "utf8"),
		normalizePem(privateKeyPem),
	);
	const publicKeyPem = publicKeyPemForPrivate(privateKeyPem);
	return {
		format: 1,
		publisher: manifest.publisher,
		keyId: keyIdForPublicKey(publicKeyPem),
		digest,
		signature: signature.toString("base64"),
	};
}

export function parseSignatureFile(
	files: ReadonlyMap<string, Buffer>,
): ProviderSignature | null {
	const raw = files.get(SIGNATURE_FILE);
	if (!raw) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(raw.toString("utf8")));
	} catch {
		throw fail("signature-invalid", `${SIGNATURE_FILE} is not valid JSON.`);
	}
	const sig = parsed as Partial<ProviderSignature> | null;
	if (
		!sig ||
		sig.format !== 1 ||
		typeof sig.publisher !== "string" ||
		typeof sig.keyId !== "string" ||
		typeof sig.digest !== "string" ||
		typeof sig.signature !== "string"
	) {
		throw fail("signature-invalid", `${SIGNATURE_FILE} is malformed.`);
	}
	return sig as ProviderSignature;
}

export function trustedKey(
	roots: TrustRoots,
	publisher: string,
	keyId: string,
): TrustRootKey | undefined {
	if (roots.revokedKeyIds.includes(keyId)) return undefined;
	return roots.keys.find((k) => k.publisher === publisher && k.keyId === keyId);
}

export function verifySignature(
	signature: ProviderSignature,
	manifest: ProviderManifest,
	digest: string,
	roots: TrustRoots,
): TrustRootKey {
	if (signature.publisher !== manifest.publisher) {
		throw fail(
			"signature-invalid",
			`Signature publisher ${signature.publisher} does not match manifest publisher ${manifest.publisher}.`,
		);
	}
	if (signature.digest !== digest) {
		throw fail(
			"digest-mismatch",
			`Signature covers ${signature.digest}, but the package contents hash to ${digest}.`,
		);
	}
	const key = trustedKey(roots, signature.publisher, signature.keyId);
	if (!key) {
		throw fail(
			"unknown-publisher",
			`No local trust root holds key ${signature.keyId} for publisher ${signature.publisher}. Add it with paradev providers trust add before staging this package.`,
		);
	}
	if (keyIdForPublicKey(key.publicKeyPem) !== key.keyId) {
		throw fail(
			"signature-invalid",
			`Trust root ${key.keyId} does not match its stored public key.`,
		);
	}
	const ok = cryptoVerify(
		null,
		Buffer.from(signatureMessage(manifest, digest), "utf8"),
		parsePublicKey(key.publicKeyPem),
		Buffer.from(signature.signature, "base64"),
	);
	if (!ok) {
		throw fail(
			"signature-invalid",
			`Signature for ${manifest.id}@${manifest.version} does not verify.`,
		);
	}
	return key;
}

export function verifySignedBytes(input: {
	publisher: string;
	keyId: string;
	signature: string;
	message: string;
	roots: TrustRoots;
}): TrustRootKey {
	const key = trustedKey(input.roots, input.publisher, input.keyId);
	if (!key) {
		throw fail(
			"unknown-publisher",
			`No local trust root holds key ${input.keyId} for publisher ${input.publisher}.`,
		);
	}
	const ok = cryptoVerify(
		null,
		Buffer.from(input.message, "utf8"),
		parsePublicKey(key.publicKeyPem),
		Buffer.from(input.signature, "base64"),
	);
	if (!ok) throw fail("signature-invalid", "Signature does not verify.");
	return key;
}

export function signBytes(message: string, privateKeyPem: string): string {
	return cryptoSign(
		null,
		Buffer.from(message, "utf8"),
		normalizePem(privateKeyPem),
	).toString("base64");
}

export function publicKeyPemForPrivate(privateKeyPem: string): string {
	return createPublicKey(createPrivateKey(normalizePem(privateKeyPem)))
		.export({ type: "spki", format: "pem" })
		.toString();
}
