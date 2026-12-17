import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	addTrustRoot,
	generateProviderSigningKey,
	keyIdForPublicKey,
	listProviderVersions,
	manageProvider,
	packProvider,
	readProviderStore,
	revokeProviderDigest,
	SIGNATURE_FILE,
	stageProviderPack,
	verifyProviderDirectory,
	verifyProviderPackFile,
} from "../../../packages/agent-setup/src/provider-store";
import { buildProviderDir } from "../../build";
import {
	PROVIDER_ID,
	providersRoot,
	type VerificationContext,
} from "./context";
import { assert, type Checker } from "./evidence";

const FAKE_DIGEST_A = `sha256:${"0".repeat(64)}`;
const FAKE_DIGEST_B = `sha256:${"1".repeat(64)}`;

async function buildUnsignedPack(
	ctx: VerificationContext,
	version: string,
): Promise<{ digest: string; packFile: string }> {
	const sourceRoot = join(ctx.scratch, "guard-src");
	const keep = (path: string) =>
		!path.includes("node_modules") && !path.endsWith("worker.mjs");
	cpSync(join(providersRoot, "sdk"), join(sourceRoot, "sdk"), {
		recursive: true,
		filter: keep,
	});
	cpSync(join(providersRoot, "example"), join(sourceRoot, "example"), {
		recursive: true,
		filter: keep,
	});
	const manifestPath = join(sourceRoot, "example", "provider.json");
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
		version: string;
	};
	manifest.version = version;
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
	const outcome = await buildProviderDir(
		join(sourceRoot, "example"),
		join(ctx.scratch, "guard-dist"),
		true,
	);
	if (outcome.kind !== "built") throw new Error("guard build was skipped");
	const packFile = join(
		ctx.scratch,
		"packs",
		`${PROVIDER_ID}-${version}.pack.json`,
	);
	const packed = await packProvider(
		join(ctx.scratch, "guard-dist", PROVIDER_ID),
		{
			outFile: packFile,
		},
	);
	assert.equal(packed.digest, outcome.digest);
	assert.equal(packed.signed, false);
	return { digest: outcome.digest, packFile };
}

export async function trustAndGuardPhase(
	ctx: VerificationContext,
	check: Checker,
): Promise<void> {
	const home = join(ctx.scratch, "guard-home");
	const keyDir = join(ctx.scratch, "test-keys");
	mkdirSync(home, { recursive: true });
	mkdirSync(keyDir, { recursive: true });
	let keyId = "";
	let signedPack = "";
	let digestV2 = "";

	await check.check(
		"a temporary test key signs the real pack inside scratch only",
		async () => {
			const key = generateProviderSigningKey();
			keyId = key.keyId;
			assert.equal(keyId, keyIdForPublicKey(key.publicKeyPem));
			const privatePath = join(keyDir, "test-private.pem");
			const publicPath = join(keyDir, "test-public.pem");
			writeFileSync(privatePath, key.privateKeyPem, { mode: 0o600 });
			writeFileSync(publicPath, key.publicKeyPem);
			assert.ok(
				privatePath.startsWith(ctx.scratch),
				"private key stays in scratch",
			);
			signedPack = join(
				ctx.scratch,
				"packs",
				`${PROVIDER_ID}-signed.pack.json`,
			);
			const packed = await packProvider(ctx.distCopy, {
				outFile: signedPack,
				privateKeyPem: key.privateKeyPem,
			});
			assert.equal(packed.signed, true);
			assert.equal(
				packed.digest,
				ctx.digest,
				"signature is excluded from the digest",
			);
			const verified = verifyProviderPackFile(signedPack);
			assert.equal(verified.digest, ctx.digest);
			assert.equal(verified.files.has(SIGNATURE_FILE), true);
			rmSync(privatePath, { force: true });
			assert.equal(
				existsSync(privatePath),
				false,
				"test private key deleted after signing",
			);
			return `keyId=${keyId.slice(0, 16)}... signed=${packed.signed}`;
		},
	);
	const publicKeyPem = readFileSync(join(keyDir, "test-public.pem"), "utf8");

	await check.expectFailure(
		"signed pack is refused before its publisher key is trusted",
		() => stageProviderPack(signedPack, { home }),
		"trust root",
	);

	await check.check(
		"signed pack stages and installs with only the public key trusted",
		async () => {
			await addTrustRoot({ publisher: "example", publicKeyPem }, home);
			const staged = await stageProviderPack(signedPack, { home });
			assert.equal(staged.digest, ctx.digest);
			assert.equal(staged.enabled, false);
			const versions = listProviderVersions(home);
			assert.equal(versions[0]?.source, "signed");
			assert.equal(versions[0]?.keyId, keyId);
			await manageProvider(
				{ id: PROVIDER_ID, digest: ctx.digest, action: "install" },
				home,
			);
			const installed = readProviderStore(home);
			assert.equal(installed.length, 1);
			assert.equal(installed[0]?.enabled, true);
			assert.equal(installed[0]?.digest, ctx.digest);
			assert.equal(
				verifyProviderDirectory(installed[0]?.directory ?? "").digest,
				ctx.digest,
				"installed signed files re-verify",
			);
			return `source=signed keyId=${keyId.slice(0, 16)}...`;
		},
	);

	await check.expectFailure(
		"disable under a stale active-digest expectation is refused",
		() =>
			manageProvider(
				{
					id: PROVIDER_ID,
					digest: ctx.digest,
					action: "disable",
					expectedActiveDigest: FAKE_DIGEST_A,
				},
				home,
			),
		"was approved",
	);
	await check.expectFailure(
		"disable approved against no active version is refused while one runs",
		() =>
			manageProvider(
				{
					id: PROVIDER_ID,
					digest: ctx.digest,
					action: "disable",
					expectedActiveDigest: null,
				},
				home,
			),
		"was approved",
	);
	await check.check(
		"stale consent changed nothing; correct consent still works",
		async () => {
			const before = readProviderStore(home);
			assert.equal(
				before[0]?.enabled,
				true,
				"still enabled after refused disables",
			);
			assert.equal(before[0]?.digest, ctx.digest);
			await manageProvider(
				{
					id: PROVIDER_ID,
					digest: ctx.digest,
					action: "disable",
					expectedActiveDigest: ctx.digest,
				},
				home,
			);
			assert.equal(readProviderStore(home)[0]?.enabled, false);
			await manageProvider(
				{
					id: PROVIDER_ID,
					digest: ctx.digest,
					action: "enable",
					expectedActiveDigest: ctx.digest,
				},
				home,
			);
			assert.equal(readProviderStore(home)[0]?.enabled, true);
			return "refused under stale consent, applied under correct consent";
		},
	);

	await check.expectFailure(
		"rollback with no previous version fails and changes nothing",
		() =>
			manageProvider(
				{
					id: PROVIDER_ID,
					digest: "",
					action: "rollback",
					expectedActiveDigest: ctx.digest,
				},
				home,
			),
		"no previous version",
	);

	await check.check(
		"a 1.0.1 target stages beside the active signed 1.0.0",
		async () => {
			const built = await buildUnsignedPack(ctx, "1.0.1");
			digestV2 = built.digest;
			assert.notEqual(digestV2, ctx.digest);
			await stageProviderPack(built.packFile, { home, trustLocal: true });
			assert.equal(readProviderStore(home)[0]?.digest, ctx.digest);
			return `v2=${digestV2.slice(0, 19)}...`;
		},
	);

	await check.expectFailure(
		"rollback under stale consent is refused before switching",
		() =>
			manageProvider(
				{
					id: PROVIDER_ID,
					digest: digestV2,
					action: "rollback",
					expectedActiveDigest: FAKE_DIGEST_B,
				},
				home,
			),
		"was approved",
	);
	await check.expectFailure(
		"rollback to an unstaged digest fails",
		() =>
			manageProvider(
				{
					id: PROVIDER_ID,
					digest: FAKE_DIGEST_A,
					action: "rollback",
					expectedActiveDigest: ctx.digest,
				},
				home,
			),
		"not staged",
	);
	await check.check(
		"rollback to 1.0.1 and back succeeds under correct consent",
		async () => {
			await manageProvider(
				{
					id: PROVIDER_ID,
					digest: digestV2,
					action: "rollback",
					expectedActiveDigest: ctx.digest,
				},
				home,
			);
			assert.equal(readProviderStore(home)[0]?.manifest.version, "1.0.1");
			await manageProvider(
				{
					id: PROVIDER_ID,
					digest: ctx.digest,
					action: "rollback",
					expectedActiveDigest: digestV2,
				},
				home,
			);
			assert.equal(readProviderStore(home)[0]?.digest, ctx.digest);
			return "active=1.0.0 previous=1.0.1";
		},
	);

	await check.check("revoking 1.0.1 blocks later rollback to it", async () => {
		await revokeProviderDigest(digestV2, home);
		return `revoked=${digestV2.slice(0, 19)}...`;
	});
	await check.expectFailure(
		"rollback to a revoked digest fails",
		() =>
			manageProvider(
				{
					id: PROVIDER_ID,
					digest: digestV2,
					action: "rollback",
					expectedActiveDigest: ctx.digest,
				},
				home,
			),
		"revoked",
	);
	await check.check(
		"active version is unchanged after every failed rollback",
		() => {
			const installed = readProviderStore(home);
			assert.equal(installed.length, 1);
			assert.equal(installed[0]?.digest, ctx.digest);
			assert.equal(installed[0]?.enabled, true);
			assert.equal(
				listProviderVersions(home).some((v) => v.digest === digestV2),
				false,
				"revoked version no longer verifies as installed",
			);
			return "active=1.0.0 enabled=true";
		},
	);
}
