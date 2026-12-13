import fs from "node:fs";
import path from "node:path";
import type { ProviderManifest } from "@superset/shared/chat-providers";
import { atomicWriteFile } from "./ledger";
import {
	collectDirectory,
	parsePack,
	SIGNATURE_FILE,
	serializePack,
	type VerifiedPackage,
	verifyFileSet,
} from "./package";
import { signProviderPackage } from "./trust";

export interface PackResult {
	packPath: string;
	digest: string;
	manifest: ProviderManifest;
	size: number;
	signed: boolean;
}

function signedPackage(
	directory: string,
	privateKeyPem?: string,
): VerifiedPackage {
	const files = collectDirectory(directory);
	if (!privateKeyPem) return verifyFileSet(files);
	files.delete(SIGNATURE_FILE);
	const unsigned = verifyFileSet(files);
	const signature = signProviderPackage(
		unsigned.manifest,
		unsigned.digest,
		privateKeyPem,
	);
	files.set(
		SIGNATURE_FILE,
		Buffer.from(`${JSON.stringify(signature, null, "\t")}\n`, "utf8"),
	);
	return verifyFileSet(files);
}

export async function packProvider(
	directory: string,
	options: { outFile: string; privateKeyPem?: string },
): Promise<PackResult> {
	const pkg = signedPackage(directory, options.privateKeyPem);
	const bytes = serializePack(pkg);
	const packPath = path.resolve(options.outFile);
	atomicWriteFile(packPath, bytes);
	return {
		packPath,
		digest: pkg.digest,
		manifest: pkg.manifest,
		size: bytes.length,
		signed: pkg.files.has(SIGNATURE_FILE),
	};
}

export function signProviderDirectory(
	directory: string,
	privateKeyPem: string,
): { digest: string; signaturePath: string; keyId: string } {
	const files = collectDirectory(directory);
	files.delete(SIGNATURE_FILE);
	const unsigned = verifyFileSet(files);
	const signature = signProviderPackage(
		unsigned.manifest,
		unsigned.digest,
		privateKeyPem,
	);
	const signaturePath = path.join(path.resolve(directory), SIGNATURE_FILE);
	atomicWriteFile(signaturePath, `${JSON.stringify(signature, null, "\t")}\n`);
	return { digest: unsigned.digest, signaturePath, keyId: signature.keyId };
}

export function verifyProviderPackFile(packPath: string): VerifiedPackage {
	return parsePack(fs.readFileSync(packPath));
}
