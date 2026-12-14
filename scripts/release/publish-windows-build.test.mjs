import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { publishWindowsBuild } from "./publish-windows-build.mjs";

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
	};
	const tag = qol ? "windows-qol-v1.2.3" : "windows-v1.2.3";
	const title = `Paradev Windows ${qol ? "QoL " : ""}1.2.3`;
	const notes =
		"## Changes\n--draft\nhttps://github.com/LimpingNinja/paradev-windows/actions/runs/123";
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
		return notes;
	}
	return {
		env,
		release,
		writes,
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

test("rejects changed notes even with the original run URL", async (t) => {
	const f = fixture(t, true);
	await f.publish();
	f.release.isDraft = true;
	f.release.body += " changed";
	await assert.rejects(f.publish(), /different provenance/);
	assert.deepEqual(f.writes, ["create", "edit"]);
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
