import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	addTrustRoot,
	generateProviderSigningKey,
	listProviderVersions,
	manageProvider,
	packProvider,
	readProviderStore,
	SIGNATURE_FILE,
	stageProviderPack,
	verifyProviderPackFile,
} from "../../packages/agent-setup/src/provider-store";
import { buildProviderDir } from "../build";

const scratch = mkdtempSync(join(tmpdir(), "provider-verification-test-"));
let packFile = "";
let digest = "";

beforeAll(async () => {
	const outcome = await buildProviderDir(
		resolve(import.meta.dir, "../example"),
		join(scratch, "dist"),
		true,
	);
	expect(outcome.kind).toBe("built");
	if (outcome.kind !== "built") throw new Error("example build was skipped");
	digest = outcome.digest;
	packFile = join(scratch, "example.studio-1.0.0.pack.json");
	const packed = await packProvider(join(scratch, "dist", "example.studio"), {
		outFile: packFile,
	});
	expect(packed.digest).toBe(digest);
	expect(packed.signed).toBe(false);
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function home(name: string): string {
	return join(scratch, name);
}

test("the unsigned pack verifies and staging without approval is refused", async () => {
	const verified = await verifyProviderPackFile(packFile);
	expect(verified.digest).toBe(digest);
	expect(verified.files.has(SIGNATURE_FILE)).toBe(false);
	expect(verified.manifest.id).toBe("example.studio");
	await expect(
		stageProviderPack(packFile, { home: home("untrusted") }),
	).rejects.toThrow("not signed");
});

test("stage then install activates the provider only in that home", async () => {
	const target = home("installed");
	const staged = await stageProviderPack(packFile, {
		home: target,
		trustLocal: true,
	});
	expect(staged.enabled).toBe(false);
	expect(readProviderStore(target)).toHaveLength(0);
	await expect(
		manageProvider(
			{ id: "no.such.provider", digest, action: "install" },
			target,
		),
	).rejects.toThrow("not staged");
	await manageProvider(
		{ id: "example.studio", digest, action: "install" },
		target,
	);
	const installed = readProviderStore(target);
	expect(installed).toHaveLength(1);
	expect(installed[0]?.digest).toBe(digest);
	expect(installed[0]?.directory.startsWith(target)).toBe(true);
	expect(readProviderStore(home("other"))).toHaveLength(0);
});

test("disable, enable and remove act on the active digest", async () => {
	const target = home("lifecycle");
	await stageProviderPack(packFile, { home: target, trustLocal: true });
	await manageProvider(
		{ id: "example.studio", digest, action: "install" },
		target,
	);
	await manageProvider(
		{ id: "example.studio", digest, action: "disable" },
		target,
	);
	expect(readProviderStore(target)[0]?.enabled).toBe(false);
	await manageProvider(
		{ id: "example.studio", digest, action: "enable" },
		target,
	);
	expect(readProviderStore(target)[0]?.enabled).toBe(true);
	await manageProvider(
		{ id: "example.studio", digest, action: "remove" },
		target,
	);
	expect(readProviderStore(target)).toHaveLength(0);
	expect(listProviderVersions(target)).toHaveLength(0);
});

test("a test-key signed pack installs only after its public key is trusted", async () => {
	const key = generateProviderSigningKey();
	const keyDir = join(scratch, "test-keys");
	mkdirSync(keyDir, { recursive: true });
	writeFileSync(join(keyDir, "private.pem"), key.privateKeyPem, {
		mode: 0o600,
	});
	const signedPack = join(scratch, "example.studio-signed.pack.json");
	const packed = await packProvider(join(scratch, "dist", "example.studio"), {
		outFile: signedPack,
		privateKeyPem: key.privateKeyPem,
	});
	expect(packed.signed).toBe(true);
	expect(packed.digest).toBe(digest);
	expect(verifyProviderPackFile(signedPack).files.has(SIGNATURE_FILE)).toBe(
		true,
	);
	const target = home("signed");
	await expect(stageProviderPack(signedPack, { home: target })).rejects.toThrow(
		"trust root",
	);
	await addTrustRoot(
		{ publisher: "example", publicKeyPem: key.publicKeyPem },
		target,
	);
	const staged = await stageProviderPack(signedPack, { home: target });
	expect(staged.digest).toBe(digest);
	expect(listProviderVersions(target)[0]?.source).toBe("signed");
	expect(listProviderVersions(target)[0]?.keyId).toBe(key.keyId);
	await manageProvider(
		{ id: "example.studio", digest, action: "install" },
		target,
	);
	expect(readProviderStore(target)[0]?.digest).toBe(digest);
});

test("stale consent refuses changes and failed rollbacks leave the active version", async () => {
	const target = home("guard");
	await stageProviderPack(packFile, { home: target, trustLocal: true });
	await manageProvider(
		{ id: "example.studio", digest, action: "install" },
		target,
	);
	const stale = `sha256:${"0".repeat(64)}`;
	await expect(
		manageProvider(
			{
				id: "example.studio",
				digest,
				action: "disable",
				expectedActiveDigest: stale,
			},
			target,
		),
	).rejects.toThrow("was approved");
	await expect(
		manageProvider(
			{
				id: "example.studio",
				digest,
				action: "disable",
				expectedActiveDigest: null,
			},
			target,
		),
	).rejects.toThrow("was approved");
	expect(readProviderStore(target)[0]?.enabled).toBe(true);
	await expect(
		manageProvider(
			{
				id: "example.studio",
				digest: "",
				action: "rollback",
				expectedActiveDigest: digest,
			},
			target,
		),
	).rejects.toThrow("no previous version");
	await expect(
		manageProvider(
			{
				id: "example.studio",
				digest: stale,
				action: "rollback",
				expectedActiveDigest: digest,
			},
			target,
		),
	).rejects.toThrow("not staged");
	const active = readProviderStore(target);
	expect(active).toHaveLength(1);
	expect(active[0]?.digest).toBe(digest);
	expect(active[0]?.enabled).toBe(true);
});
