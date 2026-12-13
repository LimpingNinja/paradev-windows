import {
	cpSync,
	existsSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	listProviderVersions,
	manageProvider,
	packProvider,
	readProviderStore,
	SIGNATURE_FILE,
	stageProviderPack,
	verifyProviderDirectory,
	verifyProviderPackFile,
} from "../../../packages/agent-setup/src/provider-store";
import { buildProviderDir } from "../../build";
import {
	HARNESS,
	PROVIDER_ID,
	providersRoot,
	type VerificationContext,
} from "./context";
import { assert, type Checker } from "./evidence";

export async function preflightAndInstall(
	ctx: VerificationContext,
	check: Checker,
): Promise<void> {
	await check.check("dist copy verifies and matches the pack digest", () => {
		const files = readdirSync(ctx.distCopy).sort();
		assert.deepEqual(files, ["icon.png", "provider.json", "worker.mjs"]);
		const verified = verifyProviderDirectory(ctx.distCopy);
		assert.equal(verified.digest, ctx.digest, "dist digest vs pack digest");
		assert.equal(verified.manifest.id, PROVIDER_ID);
		assert.equal(verified.manifest.harness, HARNESS);
		assert.equal(verified.manifest.version, "1.0.0");
		assert.equal(
			existsSync(join(ctx.distCopy, "provider.sig.json")),
			false,
			"artifact must stay unsigned",
		);
		return `files=${files.join(",")} digest=${verified.digest}`;
	});

	await check.check(
		"unsigned pack verifies without running provider code",
		async () => {
			const verified = await verifyProviderPackFile(ctx.packCopy);
			assert.equal(verified.digest, ctx.digest);
			const signed = verified.files.has(SIGNATURE_FILE);
			assert.equal(signed, false);
			assert.equal(verified.manifest.id, PROVIDER_ID);
			return `signed=${signed} digest=${verified.digest}`;
		},
	);

	await check.expectFailure(
		"staging an unsigned pack without local approval is refused",
		() => stageProviderPack(ctx.packCopy, { home: ctx.home }),
		"not signed",
	);

	await check.expectFailure(
		"managing an unknown provider id is refused",
		() =>
			manageProvider(
				{ id: "no.such.provider", digest: ctx.digest, action: "install" },
				ctx.home,
			),
		"not staged",
	);

	await check.check(
		"staging with local approval does not activate the provider",
		async () => {
			const staged = await stageProviderPack(ctx.packCopy, {
				home: ctx.home,
				trustLocal: true,
			});
			assert.equal(staged.digest, ctx.digest);
			assert.equal(staged.enabled, false);
			assert.equal(
				readProviderStore(ctx.home).length,
				0,
				"nothing launchable yet",
			);
			const versions = listProviderVersions(ctx.home);
			assert.equal(versions.length, 1);
			assert.equal(versions[0]?.state, "staged");
			return `staged digest=${staged.digest} state=${versions[0]?.state}`;
		},
	);

	await check.check(
		"install activates exactly the staged digest in the temp home",
		async () => {
			await manageProvider(
				{ id: PROVIDER_ID, digest: ctx.digest, action: "install" },
				ctx.home,
			);
			const installed = readProviderStore(ctx.home);
			assert.equal(installed.length, 1);
			const entry = installed[0];
			assert.ok(entry, "installed entry");
			assert.equal(entry.enabled, true);
			assert.equal(entry.digest, ctx.digest);
			assert.ok(
				entry.directory.startsWith(ctx.home),
				`directory ${entry.directory} must stay inside the temp home`,
			);
			const onDisk = verifyProviderDirectory(entry.directory);
			assert.equal(onDisk.digest, ctx.digest, "installed files re-verify");
			return `directory=${entry.directory}`;
		},
	);
}

export async function buildAndStageUpdate(
	ctx: VerificationContext,
	check: Checker,
): Promise<string> {
	let digestV2 = "";
	await check.check(
		"a 1.0.1 update builds in scratch and stages beside 1.0.0",
		async () => {
			const sourceRoot = join(ctx.scratch, "build-v2");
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
			manifest.version = "1.0.1";
			writeFileSync(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
			const outcome = await buildProviderDir(
				join(sourceRoot, "example"),
				join(ctx.scratch, "dist-v2"),
				true,
			);
			assert.equal(outcome.kind, "built");
			if (outcome.kind !== "built") throw new Error("update build was skipped");
			assert.equal(outcome.version, "1.0.1");
			assert.notEqual(outcome.digest, ctx.digest, "update needs a new digest");
			digestV2 = outcome.digest;
			const packFile = join(
				ctx.scratch,
				"packs",
				`${PROVIDER_ID}-1.0.1.pack.json`,
			);
			const packed = await packProvider(
				join(ctx.scratch, "dist-v2", PROVIDER_ID),
				{
					outFile: packFile,
				},
			);
			assert.equal(packed.digest, digestV2);
			assert.equal(packed.signed, false);
			const staged = await stageProviderPack(packFile, {
				home: ctx.home,
				trustLocal: true,
			});
			assert.equal(staged.digest, digestV2);
			const versions = listProviderVersions(ctx.home);
			assert.equal(versions.length, 2, "both versions held");
			const active = readProviderStore(ctx.home);
			assert.equal(
				active[0]?.digest,
				ctx.digest,
				"1.0.0 stays active until update",
			);
			return `v2 digest=${digestV2} versions=${versions
				.map((v) => `${v.manifest.version}:${v.state}`)
				.join(",")}`;
		},
	);
	return digestV2;
}
