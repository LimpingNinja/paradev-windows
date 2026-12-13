import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	createProviderCatalog,
	type ProviderFetch,
	previewProviderCatalog,
	stageProviderFromCatalog,
} from "./catalog";
import {
	packProvider,
	signProviderDirectory,
	verifyProviderPackFile,
} from "./pack";
import {
	listProviderCatalog,
	listProviderVersions,
	manageProvider,
	readProviderStore,
	stageProvider,
	stageProviderPack,
} from "./store";
import { makeProviderDir } from "./test-fixture";
import {
	addTrustRoot,
	generateProviderSigningKey,
	keyIdForPublicKey,
	readTrustRoots,
	removeTrustRoot,
	revokeProviderDigest,
} from "./trust";

let root: string;
let home: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "provider-trust-"));
	home = path.join(root, "home");
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function makeProvider(
	overrides: Record<string, unknown> = {},
	worker?: string,
): string {
	return makeProviderDir(root, overrides, worker);
}

const future = () => new Date(Date.now() + 86_400_000).toISOString();
const past = () => new Date(Date.now() - 86_400_000).toISOString();

describe("signed packages", () => {
	test("a signed package stages only when its publisher key is a local root", async () => {
		const dir = makeProvider();
		const key = generateProviderSigningKey();
		signProviderDirectory(dir, key.privateKeyPem);

		await expect(stageProvider(dir, { home })).rejects.toMatchObject({
			code: "unknown-publisher",
		});

		const added = await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		expect(added.keyId).toBe(key.keyId);
		expect(readTrustRoots(home).keys).toHaveLength(1);

		const staged = await stageProvider(dir, { home });
		expect(listProviderVersions(home)).toMatchObject([
			{ digest: staged.digest, source: "signed", keyId: key.keyId },
		]);
	});

	test("changing a signed package after signing is refused", async () => {
		const dir = makeProvider();
		const key = generateProviderSigningKey();
		signProviderDirectory(dir, key.privateKeyPem);
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		fs.writeFileSync(path.join(dir, "worker.mjs"), "tampered\n");
		await expect(stageProvider(dir, { home })).rejects.toMatchObject({
			code: "digest-mismatch",
		});
		expect(listProviderCatalog(home)).toEqual([]);
	});

	test("a revoked digest leaves the store and cannot be re-enabled", async () => {
		const staged = await stageProvider(makeProvider(), {
			home,
			trustLocal: true,
		});
		await manageProvider(
			{ id: staged.manifest.id, action: "install", digest: staged.digest },
			home,
		);
		await revokeProviderDigest(staged.digest, home);
		expect(readProviderStore(home)).toEqual([]);
		await expect(
			manageProvider(
				{ id: staged.manifest.id, action: "enable", digest: staged.digest },
				home,
			),
		).rejects.toMatchObject({ code: "revoked" });
	});
});

test("a revoked previous version blocks every rollback to it", async () => {
	const v1 = await stageProvider(makeProvider(), { home, trustLocal: true });
	await manageProvider(
		{ id: v1.manifest.id, action: "install", digest: v1.digest },
		home,
	);
	const v11 = await stageProvider(
		makeProvider({ version: "1.1.0" }, "export const v = 11;\n"),
		{ home, trustLocal: true },
	);
	await manageProvider(
		{ id: v1.manifest.id, action: "update", digest: v11.digest },
		home,
	);
	await revokeProviderDigest(v1.digest, home);
	await expect(
		manageProvider(
			{ id: v1.manifest.id, action: "rollback", digest: "" },
			home,
		),
	).rejects.toMatchObject({ code: "revoked" });
	await expect(
		manageProvider(
			{ id: v1.manifest.id, action: "rollback", digest: v1.digest },
			home,
		),
	).rejects.toMatchObject({ code: "revoked" });
	expect(readProviderStore(home)[0]?.manifest.version).toBe("1.1.0");
});

describe("re-signing a staged digest", () => {
	test("unsigned then signed refuses without changing the installed version, and remove then stage recovers", async () => {
		const dir = makeProvider();
		const first = await stageProvider(dir, { home, trustLocal: true });
		await manageProvider(
			{ id: first.manifest.id, action: "install", digest: first.digest },
			home,
		);
		const key = generateProviderSigningKey();
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		signProviderDirectory(dir, key.privateKeyPem);

		await expect(stageProvider(dir, { home })).rejects.toMatchObject({
			code: "conflict",
		});
		expect(readProviderStore(home)[0]?.digest).toBe(first.digest);
		expect(listProviderVersions(home)).toMatchObject([
			{ digest: first.digest, source: "local" },
		]);

		await manageProvider(
			{ id: first.manifest.id, action: "remove", digest: first.digest },
			home,
		);
		const signed = await stageProvider(dir, { home });
		expect(signed.digest).toBe(first.digest);
		await manageProvider(
			{ id: signed.manifest.id, action: "install", digest: signed.digest },
			home,
		);
		expect(listProviderVersions(home)).toMatchObject([
			{ digest: first.digest, source: "signed", keyId: key.keyId },
		]);
	});

	test("a rotated key refuses without changing the recorded key, and the same signature restages cleanly", async () => {
		const dir = makeProvider();
		const keyA = generateProviderSigningKey();
		const keyB = generateProviderSigningKey();
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: keyA.publicKeyPem },
			home,
		);
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: keyB.publicKeyPem },
			home,
		);
		signProviderDirectory(dir, keyA.privateKeyPem);
		const first = await stageProvider(dir, { home });
		await manageProvider(
			{ id: first.manifest.id, action: "install", digest: first.digest },
			home,
		);

		const again = await stageProvider(dir, { home });
		expect(again.digest).toBe(first.digest);

		signProviderDirectory(dir, keyB.privateKeyPem);
		await expect(stageProvider(dir, { home })).rejects.toMatchObject({
			code: "conflict",
		});
		expect(listProviderVersions(home)).toMatchObject([
			{ digest: first.digest, source: "signed", keyId: keyA.keyId },
		]);
		expect(readProviderStore(home)[0]?.digest).toBe(first.digest);

		fs.rmSync(path.join(dir, "provider.sig.json"));
		await expect(
			stageProvider(dir, { home, trustLocal: true }),
		).rejects.toMatchObject({ code: "conflict" });
		expect(readProviderStore(home)[0]?.digest).toBe(first.digest);
	});
});

describe("windows file encodings", () => {
	test("a BOM manifest and signature, and a CRLF key, verify the same as clean files", async () => {
		const dir = makeProvider();
		const manifestPath = path.join(dir, "provider.json");
		fs.writeFileSync(
			manifestPath,
			Buffer.concat([
				Buffer.from([0xef, 0xbb, 0xbf]),
				fs.readFileSync(manifestPath),
			]),
		);
		const key = generateProviderSigningKey();
		const crlfPublic = `\uFEFF${key.publicKeyPem.replaceAll("\n", "\r\n")}`;
		expect(keyIdForPublicKey(crlfPublic)).toBe(key.keyId);
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: crlfPublic },
			home,
		);
		signProviderDirectory(
			dir,
			`\uFEFF${key.privateKeyPem.replaceAll("\n", "\r\n")}`,
		);
		const sigPath = path.join(dir, "provider.sig.json");
		fs.writeFileSync(
			sigPath,
			Buffer.concat([
				Buffer.from([0xef, 0xbb, 0xbf]),
				fs.readFileSync(sigPath),
			]),
		);

		const staged = await stageProvider(dir, { home });
		expect(staged.manifest.id).toBe("example.studio");
		expect(listProviderVersions(home)[0]?.source).toBe("signed");
	});

	test("a staged signed version stays pending with a precise error after its root is removed", async () => {
		const dir = makeProvider();
		const key = generateProviderSigningKey();
		signProviderDirectory(dir, key.privateKeyPem);
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		const staged = await stageProvider(dir, { home });

		await removeTrustRoot({ publisher: "example", keyId: key.keyId }, home);
		expect(listProviderCatalog(home)).toEqual([]);
		await expect(
			manageProvider(
				{ id: staged.manifest.id, action: "install", digest: staged.digest },
				home,
			),
		).rejects.toMatchObject({ code: "unknown-publisher" });
		expect(fs.existsSync(staged.directory)).toBe(true);

		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		await manageProvider(
			{ id: staged.manifest.id, action: "install", digest: staged.digest },
			home,
		);
		expect(readProviderStore(home)[0]?.digest).toBe(staged.digest);
	});
});

describe("packs and catalogs", () => {
	test("pack signs, verifies, and stages without the source folder", async () => {
		const dir = makeProvider();
		const key = generateProviderSigningKey();
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		const packed = await packProvider(dir, {
			outFile: path.join(root, "example.provider-pack.json"),
			privateKeyPem: key.privateKeyPem,
		});
		expect(packed.signed).toBe(true);
		expect(verifyProviderPackFile(packed.packPath).digest).toBe(packed.digest);

		const staged = await stageProviderPack(packed.packPath, { home });
		expect(staged.digest).toBe(packed.digest);
		expect(fs.existsSync(path.join(staged.directory, "worker.mjs"))).toBe(true);
	});

	test("a local signed catalog stages its pack and rejects a wrong digest", async () => {
		const dir = makeProvider();
		const key = generateProviderSigningKey();
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		const packed = await packProvider(dir, {
			outFile: path.join(root, "bundle", "example.pack.json"),
			privateKeyPem: key.privateKeyPem,
		});
		const catalog = createProviderCatalog({
			publisher: "example",
			expiresAt: future(),
			privateKeyPem: key.privateKeyPem,
			entries: [
				{
					id: packed.manifest.id,
					version: packed.manifest.version,
					digest: packed.digest,
					pack: "example.pack.json",
					size: packed.size,
				},
			],
		});
		const catalogPath = path.join(root, "bundle", "catalog.json");
		fs.writeFileSync(catalogPath, JSON.stringify(catalog));

		const staged = await stageProviderFromCatalog(
			{ catalog: catalogPath, id: packed.manifest.id },
			{ home },
		);
		expect(staged.digest).toBe(packed.digest);
		expect(listProviderVersions(home)[0]?.source).toBe("catalog");

		const wrong = createProviderCatalog({
			publisher: "example",
			expiresAt: future(),
			privateKeyPem: key.privateKeyPem,
			entries: [
				{
					id: packed.manifest.id,
					version: packed.manifest.version,
					digest: `sha256:${"0".repeat(64)}`,
					pack: "example.pack.json",
				},
			],
		});
		fs.writeFileSync(catalogPath, JSON.stringify(wrong));
		await expect(
			stageProviderFromCatalog(
				{ catalog: catalogPath, id: packed.manifest.id },
				{ home },
			),
		).rejects.toMatchObject({ code: "digest-mismatch" });
	});

	test("preview marks an untrusted catalog without staging it", async () => {
		const key = generateProviderSigningKey();
		const catalog = createProviderCatalog({
			publisher: "example",
			expiresAt: future(),
			privateKeyPem: key.privateKeyPem,
			entries: [
				{
					id: "example.studio",
					version: "1.0.0",
					digest: `sha256:${"1".repeat(64)}`,
					pack: "example.pack.json",
					label: "Example Studio",
				},
			],
		});
		const catalogPath = path.join(root, "preview.json");
		fs.writeFileSync(catalogPath, JSON.stringify(catalog));

		const preview = await previewProviderCatalog(catalogPath, { home });
		expect(preview.trusted).toBe(false);
		expect(preview.keyId).toBe(key.keyId);
		expect(preview.entries[0]?.label).toBe("Example Studio");
		expect(listProviderCatalog(home)).toEqual([]);

		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		const trusted = await previewProviderCatalog(catalogPath, { home });
		expect(trusted.trusted).toBe(true);
	});

	test("an expired catalog and a plain http download are refused", async () => {
		const key = generateProviderSigningKey();
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		const expired = createProviderCatalog({
			publisher: "example",
			expiresAt: past(),
			privateKeyPem: key.privateKeyPem,
			entries: [],
		});
		const catalogPath = path.join(root, "catalog.json");
		fs.writeFileSync(catalogPath, JSON.stringify(expired));
		await expect(
			stageProviderFromCatalog(
				{ catalog: catalogPath, id: "example.studio" },
				{ home },
			),
		).rejects.toMatchObject({ code: "expired-catalog" });

		await expect(
			stageProviderFromCatalog(
				{
					catalog: "http://example.invalid/catalog.json",
					id: "example.studio",
				},
				{ home },
			),
		).rejects.toMatchObject({ code: "download-failed" });
	});

	test("an https catalog stages through an injected fetch", async () => {
		const dir = makeProvider();
		const key = generateProviderSigningKey();
		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		const packed = await packProvider(dir, {
			outFile: path.join(root, "example.pack.json"),
			privateKeyPem: key.privateKeyPem,
		});
		const catalog = createProviderCatalog({
			publisher: "example",
			expiresAt: future(),
			privateKeyPem: key.privateKeyPem,
			entries: [
				{
					id: packed.manifest.id,
					version: packed.manifest.version,
					digest: packed.digest,
					pack: "packs/example.pack.json",
					size: packed.size,
				},
			],
		});
		const bodies = new Map<string, Buffer>([
			[
				"https://providers.example/catalog.json",
				Buffer.from(JSON.stringify(catalog)),
			],
			[
				"https://providers.example/packs/example.pack.json",
				fs.readFileSync(packed.packPath),
			],
		]);
		const fetchImpl: ProviderFetch = async (url) => {
			const body = bodies.get(url);
			return {
				ok: Boolean(body),
				status: body ? 200 : 404,
				arrayBuffer: async () =>
					(body ?? Buffer.alloc(0)).buffer as ArrayBuffer,
			};
		};
		const staged = await stageProviderFromCatalog(
			{
				catalog: "https://providers.example/catalog.json",
				id: packed.manifest.id,
			},
			{ home, fetchImpl },
		);
		expect(staged.digest).toBe(packed.digest);
	});

	test("failed catalog staging leaves no package, entry, or active change", async () => {
		const dir = makeProvider();
		const key = generateProviderSigningKey();
		const packed = await packProvider(dir, {
			outFile: path.join(root, "bundle", "example.pack.json"),
			privateKeyPem: key.privateKeyPem,
		});
		const catalogPath = path.join(root, "bundle", "catalog.json");
		const writeCatalog = (digest: string) =>
			fs.writeFileSync(
				catalogPath,
				Buffer.concat([
					Buffer.from([0xef, 0xbb, 0xbf]),
					Buffer.from(
						JSON.stringify(
							createProviderCatalog({
								publisher: "example",
								expiresAt: future(),
								privateKeyPem: key.privateKeyPem,
								entries: [
									{
										id: packed.manifest.id,
										version: packed.manifest.version,
										digest,
										pack: "example.pack.json",
										size: packed.size,
									},
								],
							}),
						),
					),
				]),
			);
		const packages = path.join(home, "providers", "packages");

		writeCatalog(packed.digest);
		await expect(
			stageProviderFromCatalog(
				{ catalog: catalogPath, id: packed.manifest.id },
				{ home },
			),
		).rejects.toMatchObject({ code: "unknown-publisher" });
		expect(fs.existsSync(packages)).toBe(false);
		expect(listProviderCatalog(home)).toEqual([]);
		expect(readProviderStore(home)).toEqual([]);

		await addTrustRoot(
			{ publisher: "example", publicKeyPem: key.publicKeyPem },
			home,
		);
		writeCatalog(`sha256:${"0".repeat(64)}`);
		await expect(
			stageProviderFromCatalog(
				{ catalog: catalogPath, id: packed.manifest.id },
				{ home },
			),
		).rejects.toMatchObject({ code: "digest-mismatch" });
		expect(fs.existsSync(packages)).toBe(false);
		expect(listProviderCatalog(home)).toEqual([]);

		writeCatalog(packed.digest);
		const staged = await stageProviderFromCatalog(
			{ catalog: catalogPath, id: packed.manifest.id },
			{ home },
		);
		expect(staged.digest).toBe(packed.digest);
		expect(readProviderStore(home)).toEqual([]);
	});

	test("a corrupt ledger stops staging before any package file is written", async () => {
		const storeDir = path.join(home, "providers");
		fs.mkdirSync(storeDir, { recursive: true });
		fs.writeFileSync(path.join(storeDir, "store.json"), "{ not json");
		fs.writeFileSync(path.join(storeDir, "store.json.bak"), "{ not json");
		await expect(
			stageProvider(makeProvider(), { home, trustLocal: true }),
		).rejects.toMatchObject({ code: "corrupt-store" });
		expect(fs.existsSync(path.join(storeDir, "packages"))).toBe(false);
	});
});
