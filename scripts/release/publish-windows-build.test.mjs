import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import {
	additiveAssetName,
	publishWindowsBuild,
} from "./publish-windows-build.mjs";
import {
	formatWindowsBuildRecord,
	parseWindowsBuildRecords,
	windowsBuildId,
} from "./windows-release-notes.mjs";

const kit = "provider-author-kit.zip";
const pack = "demo.pack.json";
const base = [
	"desktop/Paradev-1.2.3-x64.exe",
	"desktop/Paradev-1.2.3-x64.exe.blockmap",
	"desktop/latest.yml",
	"bridge/superset-win32-x64.tar.gz",
];

function fixture(t, qol, providers = []) {
	const dir = mkdtempSync(join(process.cwd(), ".windows-release-"));
	t.after(() => rmSync(dir, { recursive: true }));
	for (const folder of ["desktop", "bridge", "providers"]) {
		mkdirSync(join(dir, folder));
	}
	for (const file of [...base, ...providers.map((p) => `providers/${p}`)]) {
		writeFileSync(join(dir, file), "x");
	}
	const env = {
		GITHUB_REPOSITORY: "LimpingNinja/paradev-windows",
		GITHUB_RUN_ID: "123",
		UPSTREAM_TAG: "desktop-v1.2.3",
		UPSTREAM_COMMIT: "a".repeat(40),
		WINDOWS_COMMIT: "b".repeat(40),
		QOL_COMMIT: qol ? "c".repeat(40) : "",
		WINDOWS_REVISION: `${qol ? "qol-" : ""}1.2.3-r1.2`,
		BUILD_DATE: "2026-12-17",
	};
	const tag = qol ? "windows-qol-v1.2.3" : "windows-v1.2.3";
	const title = `Paradev Windows ${qol ? "QoL " : ""}1.2.3`;
	const rawNotes =
		"## Changes\n--draft\nhttps://github.com/LimpingNinja/paradev-windows/actions/runs/123";
	const baselineRecord = {
		upstream: env.UPSTREAM_COMMIT,
		windows: env.WINDOWS_COMMIT,
		qol: qol ? env.QOL_COMMIT : null,
		date: env.BUILD_DATE,
	};
	baselineRecord.id = windowsBuildId(baselineRecord);
	const notes = `${rawNotes}\n\n${formatWindowsBuildRecord(baselineRecord)}\n`;
	const writes = [];
	const asset = (path) => ({
		name: basename(path),
		size: 1,
		digest: `sha256:${createHash("sha256").update("x").digest("hex")}`,
	});
	const release = {
		name: title,
		targetCommitish: env.QOL_COMMIT || env.WINDOWS_COMMIT,
		body: notes,
		isDraft: true,
		isPrerelease: qol,
		url: "published",
		assets: base.map(asset),
	};
	let exists = false;
	function runGh(args, input) {
		assert.equal(args[2], tag);
		assert.ok(!args.includes("--clobber"));
		if (args[1] === "view") {
			if (!exists) {
				throw Object.assign(new Error(), { stderr: "release not found" });
			}
			return JSON.stringify(release);
		}
		writes.push(args[1]);
		if (args[1] === "upload") {
			release.assets.push(...args.slice(3).map(asset));
			return;
		}
		if (
			args[1] === "edit" &&
			args.includes("--notes-file") &&
			!args.includes("--draft=false")
		) {
			release.body = input;
			return;
		}
		assert.equal(args.includes("--prerelease"), qol);
		assert.equal(args.includes("--latest=false"), qol);
		if (args[1] === "create") {
			assert.ok(!exists && args.includes("--draft"));
			assert.equal(args[args.indexOf("--title") + 1], title);
			release.name = args[args.indexOf("--title") + 1];
			assert.equal(args[args.indexOf("--target") + 1], release.targetCommitish);
			assert.equal(args[args.indexOf("--notes-file") + 1], "-");
			assert.equal(input, notes);
			release.assets = args.slice(3, args.indexOf("--draft")).map(asset);
			exists = true;
		} else {
			assert.equal(args[1], "edit");
			assert.ok(args.includes("--draft=false"));
			release.isDraft = false;
		}
	}
	async function windowsReleaseNotes(context) {
		assert.equal(context.tag, tag);
		assert.equal(context.windowsCommit, env.WINDOWS_COMMIT);
		assert.equal(context.qolCommit, env.QOL_COMMIT);
		return rawNotes;
	}
	return {
		env,
		release,
		writes,
		baselineRecord,
		publish: (generate = windowsReleaseNotes) =>
			publishWindowsBuild(dir, { env, runGh, windowsReleaseNotes: generate }),
	};
}

for (const qol of [false, true]) {
	test(`${qol ? "QoL" : "stable"} publishes only channel assets and retries read-only`, async (t) => {
		const f = fixture(t, qol, [kit, pack, "ignore.txt"]);
		f.env.INCLUDE_PROVIDER_PACKS = "true";
		assert.equal(await f.publish(), "published");
		assert.equal(
			f.release.name,
			qol ? "Paradev Windows QoL 1.2.3" : "Paradev Windows 1.2.3",
		);
		assert.deepEqual(
			f.release.assets.slice(4).map((a) => a.name),
			qol ? [pack, kit] : [],
		);
		await f.publish();
		assert.deepEqual(f.writes, ["create", "edit"]);
	});
}

test("QoL resumes a partial draft without replacing assets", async (t) => {
	const f = fixture(t, true, [pack]);
	await f.publish();
	f.release.isDraft = true;
	assert.equal(f.release.assets.pop().name, pack);
	await f.publish();
	assert.deepEqual(f.writes, ["create", "edit", "upload", "edit"]);
});

test("stable resumes an incomplete same-source draft on retry", async (t) => {
	const f = fixture(t, false);
	await f.publish();
	f.release.isDraft = true;
	assert.equal(f.release.assets.pop().name, "superset-win32-x64.tar.gz");
	await f.publish();
	assert.deepEqual(f.writes, ["create", "edit", "upload", "edit"]);
});

test("rejects a tampered build record", async (t) => {
	const f = fixture(t, true);
	await f.publish();
	f.release.body = f.release.body.replace(
		f.baselineRecord.id,
		"b-0000000000",
	);
	await assert.rejects(f.publish(), /Invalid Windows build record/);
	assert.deepEqual(f.writes, ["create", "edit"]);
});

for (const qol of [false, true]) {
	test(`${qol ? "QoL" : "stable"} adds a dated build without touching originals`, async (t) => {
		const f = fixture(t, qol, [kit, pack]);
		f.env.INCLUDE_PROVIDER_PACKS = "true";
		await f.publish();
		const originalBody = f.release.body;
		const originalNames = f.release.assets.map((a) => a.name);

		f.env.WINDOWS_COMMIT = "d".repeat(40);
		f.env.BUILD_DATE = "2026-12-20";
		assert.equal(await f.publish(), "published");

		const provenance = {
			upstream: f.env.UPSTREAM_COMMIT,
			windows: f.env.WINDOWS_COMMIT,
			qol: qol ? f.env.QOL_COMMIT : null,
		};
		const id = windowsBuildId(provenance);
		const names = f.release.assets.map((a) => a.name);
		assert.deepEqual(names.slice(0, originalNames.length), originalNames);
		assert.ok(names.includes(additiveAssetName("Paradev-1.2.3-x64.exe", id)));
		assert.ok(!names.some((name) => name.includes("latest") && name.includes(id)));
		assert.ok(f.release.body.includes(originalBody.split("\n")[0]));
		assert.ok(f.release.body.includes("## Updated builds"));
		assert.ok(f.release.body.includes(`2026-12-20 · build \`${id}\``));
		assert.ok(
			f.release.body.includes(
				`releases/download/${qol ? "windows-qol-v1.2.3" : "windows-v1.2.3"}/${additiveAssetName("Paradev-1.2.3-x64.exe", id)}`,
			),
		);
		const records = parseWindowsBuildRecords(f.release.body);
		assert.equal(records.length, 2);
		assert.equal(records[1].windows, f.env.WINDOWS_COMMIT);
		assert.deepEqual(f.writes, ["create", "edit", "upload", "edit"]);

		await f.publish();
		assert.deepEqual(f.writes, ["create", "edit", "upload", "edit"]);
	});
}

test("additive publish resumes missing files and rejects digest drift", async (t) => {
	const f = fixture(t, false);
	await f.publish();
	f.env.WINDOWS_COMMIT = "d".repeat(40);
	await f.publish();
	const id = windowsBuildId({
		upstream: f.env.UPSTREAM_COMMIT,
		windows: f.env.WINDOWS_COMMIT,
		qol: null,
	});
	const bridge = additiveAssetName("superset-win32-x64.tar.gz", id);
	f.release.assets = f.release.assets.filter((a) => a.name !== bridge);
	await f.publish();
	assert.ok(f.release.assets.some((a) => a.name === bridge));
	assert.deepEqual(f.writes, ["create", "edit", "upload", "edit", "upload"]);

	const installer = f.release.assets.find((a) =>
		a.name.includes(id) && a.name.endsWith(".exe"),
	);
	installer.digest = "changed";
	const before = [...f.writes];
	await assert.rejects(f.publish(), /differs/);
	assert.deepEqual(f.writes, before);
});

test("rejects an existing release with a different title", async (t) => {
	const f = fixture(t, false);
	await f.publish();
	f.release.isDraft = true;
	f.release.name = "[Current] Paradev Windows 1.2.3 (r1.2)";
	await assert.rejects(f.publish(), /different provenance/);
	assert.deepEqual(f.writes, ["create", "edit"]);
});

test("rejects changed published asset digests", async (t) => {
	const f = fixture(t, false);
	await f.publish();
	f.release.assets[0].digest = "changed";
	await assert.rejects(f.publish(), /differs/);
	assert.deepEqual(f.writes, ["create", "edit"]);
});

test("requires both provider artifacts when enabled", async (t) => {
	for (const files of [[kit], [pack]]) {
		const f = fixture(t, true, files);
		f.env.INCLUDE_PROVIDER_PACKS = "true";
		await assert.rejects(f.publish(), /Missing required provider/);
		assert.deepEqual(f.writes, []);
	}
});

test("limits notes by UTF-8 byte length", async (t) => {
	const f = fixture(t, false);
	await assert.rejects(
		f.publish(async () => f.release.body + "é".repeat(63_000)),
		/oversized/,
	);
	assert.deepEqual(f.writes, []);
});
const fakeAsset = (name) => ({
	name,
	size: 1,
	digest: `sha256:${createHash("sha256").update("x").digest("hex")}`,
});

test("additive publish resumes an interrupted upload before the notes edit", async (t) => {
	const f = fixture(t, false);
	await f.publish();
	f.env.WINDOWS_COMMIT = "d".repeat(40);
	const id = windowsBuildId({
		upstream: f.env.UPSTREAM_COMMIT,
		windows: f.env.WINDOWS_COMMIT,
		qol: null,
	});
	// Only the installer reached the release before the interruption.
	// The notes still hold no record of this build.
	f.release.assets.push(
		fakeAsset(additiveAssetName("Paradev-1.2.3-x64.exe", id)),
	);
	assert.equal(await f.publish(), "published");
	const names = f.release.assets.map((a) => a.name);
	for (const name of [
		"Paradev-1.2.3-x64.exe",
		"Paradev-1.2.3-x64.exe.blockmap",
		"superset-win32-x64.tar.gz",
	]) {
		assert.ok(names.includes(additiveAssetName(name, id)), name);
		assert.equal(
			names.filter((n) => n === additiveAssetName(name, id)).length,
			1,
		);
	}
	assert.equal(parseWindowsBuildRecords(f.release.body).length, 2);
	assert.deepEqual(f.writes, ["create", "edit", "upload", "edit"]);

	await f.publish();
	assert.deepEqual(f.writes, ["create", "edit", "upload", "edit"]);
});

test("failed notes edit with all files present only retries the edit", async (t) => {
	const f = fixture(t, false);
	await f.publish();
	f.env.WINDOWS_COMMIT = "d".repeat(40);
	const id = windowsBuildId({
		upstream: f.env.UPSTREAM_COMMIT,
		windows: f.env.WINDOWS_COMMIT,
		qol: null,
	});
	for (const name of [
		"Paradev-1.2.3-x64.exe",
		"Paradev-1.2.3-x64.exe.blockmap",
		"superset-win32-x64.tar.gz",
	]) {
		f.release.assets.push(fakeAsset(additiveAssetName(name, id)));
	}
	assert.equal(await f.publish(), "published");
	assert.equal(parseWindowsBuildRecords(f.release.body).length, 2);
	assert.deepEqual(f.writes, ["create", "edit", "edit"]);
});

test("additive publish keeps older provider pack versions", async (t) => {
	const f = fixture(t, true, [kit, pack]);
	f.env.INCLUDE_PROVIDER_PACKS = "true";
	await f.publish();
	// Originals from an older pack version stay on the release beside
	// the current pack, including a file from the recorded first build.
	f.release.assets.push(fakeAsset("muse-1.0.2.pack.json"));
	f.release.assets.push(
		fakeAsset(
			additiveAssetName("muse-1.0.2.pack.json", f.baselineRecord.id),
		),
	);
	f.env.WINDOWS_COMMIT = "d".repeat(40);
	assert.equal(await f.publish(), "published");
	const names = f.release.assets.map((a) => a.name);
	assert.ok(names.includes("muse-1.0.2.pack.json"));
	assert.ok(
		names.includes(
			additiveAssetName("muse-1.0.2.pack.json", f.baselineRecord.id),
		),
	);
	assert.deepEqual(f.writes, ["create", "edit", "upload", "edit"]);
});

test("additive publish stops when an original file is missing", async (t) => {
	for (const missing of [
		"Paradev-1.2.3-x64.exe",
		"Paradev-1.2.3-x64.exe.blockmap",
		"latest.yml",
		"superset-win32-x64.tar.gz",
	]) {
		const f = fixture(t, false);
		await f.publish();
		f.release.assets = f.release.assets.filter((a) => a.name !== missing);
		f.env.WINDOWS_COMMIT = "d".repeat(40);
		await assert.rejects(f.publish(), /missing original build assets/);
		assert.deepEqual(f.writes, ["create", "edit"]);
	}
});
