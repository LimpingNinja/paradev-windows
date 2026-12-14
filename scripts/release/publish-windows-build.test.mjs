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
	const tag = `windows-v1.2.3-rev000001.002${qol ? "-qol" : ""}`;
	const notes =
		"## Changes\n--draft\nhttps://github.com/LimpingNinja/paradev-windows/actions/runs/123";
	const writes = [];
	const asset = (path) => ({
		name: basename(path),
		size: 1,
		digest: `sha256:${createHash("sha256").update("x").digest("hex")}`,
	});
	const release = {
		id: 900,
		name: `Paradev Windows ${qol ? "QoL " : ""}1.2.3 (r1.2)`,
		targetCommitish: env.QOL_COMMIT || env.WINDOWS_COMMIT,
		body: notes,
		isDraft: true,
		isPrerelease: qol,
		url: "published",
		assets: base.map(asset),
	};
	const seeded = [];
	const patches = [];
	let exists = false;
	let ownListed = true;
	let corruptList = false;
	function runGh(args, input) {
		if (args[0] === "api") {
			if (args.includes("PATCH")) {
				assert.equal(args[args.indexOf("-X") + 1], "PATCH");
				const path = args.find((arg) => arg.startsWith("repos/"));
				const id = Number(path.split("/").pop());
				const fields = args.filter((_arg, index) => args[index - 1] === "-f");
				assert.deepEqual(
					fields.map((field) => field.split("=")[0]),
					["name"],
				);
				const name = fields[0].slice("name=".length);
				patches.push({ id, name });
				const target =
					id === release.id ? release : seeded.find((item) => item.id === id);
				assert.ok(target);
				target.name = name;
				return "";
			}
			assert.ok(args.includes("--paginate"));
			const listed =
				exists && ownListed
					? [
							{
								id: release.id,
								tag_name: tag,
								name: release.name,
								draft: release.isDraft,
							},
							...seeded,
						]
					: seeded;
			const lines = listed.map((item) =>
				JSON.stringify({
					id: item.id,
					tag_name: item.tag_name,
					name: item.name,
					draft: item.draft ?? false,
				}),
			);
			if (corruptList) lines.push("{broken");
			return lines.join("\n");
		}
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
		patches,
		seeded,
		seed: (items) => seeded.push(...items),
		setOwnListed: (value) => {
			ownListed = value;
		},
		setCorruptList: (value) => {
			corruptList = value;
		},
		publish: (generate = windowsReleaseNotes) =>
			publishWindowsBuild(dir, { env, runGh, windowsReleaseNotes: generate }),
	};
}

for (const qol of [false, true]) {
	test(`${qol ? "QoL" : "stable"} publishes only channel assets and retries read-only`, async (t) => {
		const f = fixture(t, qol, [kit, pack, "ignore.txt"]);
		f.env.INCLUDE_PROVIDER_PACKS = "true";
		assert.equal(await f.publish(), "published");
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

test("rejects changed notes even with the original run URL", async (t) => {
	const f = fixture(t, true);
	await f.publish();
	f.release.isDraft = true;
	f.release.body += " changed";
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

test("stable rotation crowns newest published stable and ignores QoL, drafts, and unrelated", async (t) => {
	const f = fixture(t, false);
	f.seed([
		{
			id: 1,
			tag_name: "windows-v1.2.2-r1.1",
			name: "[Current] Paradev Windows 1.2.2 (r1.1)",
		},
		{
			id: 2,
			tag_name: "windows-qol-v1.2.2-r1.1",
			name: "[Current] Paradev Windows QoL 1.2.2 (r1.1)",
		},
		{ id: 3, tag_name: "desktop-v1.2.3", name: "[Current] Upstream" },
		{
			id: 4,
			tag_name: "windows-v1.2.3-rev000009.001",
			name: "[Current] Paradev Windows 1.2.3 (r9.1)",
			draft: true,
		},
	]);
	assert.equal(await f.publish(), "published");
	assert.deepEqual(f.patches, [
		{ id: 900, name: "[Current] Paradev Windows 1.2.3 (r1.2)" },
		{ id: 1, name: "Paradev Windows 1.2.2 (r1.1)" },
	]);
	assert.equal(f.seeded[1].name, "[Current] Paradev Windows QoL 1.2.2 (r1.1)");
	assert.equal(f.seeded[2].name, "[Current] Upstream");
	assert.equal(f.seeded[3].name, "[Current] Paradev Windows 1.2.3 (r9.1)");
	await f.publish();
	assert.equal(f.patches.length, 2);
});

test("QoL rotation crowns newest published QoL without touching stable", async (t) => {
	const f = fixture(t, true);
	f.seed([
		{
			id: 1,
			tag_name: "windows-qol-v1.2.2-r1.1",
			name: "[Current] Paradev Windows QoL 1.2.2 (r1.1)",
		},
		{
			id: 2,
			tag_name: "windows-v1.2.3-rev000008.001",
			name: "[Current] Paradev Windows 1.2.3 (r8.1)",
		},
	]);
	assert.equal(await f.publish(), "published");
	assert.deepEqual(f.patches, [
		{ id: 900, name: "[Current] Paradev Windows QoL 1.2.3 (r1.2)" },
		{ id: 1, name: "Paradev Windows QoL 1.2.2 (r1.1)" },
	]);
	assert.equal(f.seeded[1].name, "[Current] Paradev Windows 1.2.3 (r8.1)");
});

test("older rerun does not demote a newer published release", async (t) => {
	const f = fixture(t, false);
	f.seed([
		{
			id: 5,
			tag_name: "windows-v1.2.3-rev000002.001",
			name: "[Current] Paradev Windows 1.2.3 (r2.1)",
		},
	]);
	assert.equal(await f.publish(), "published");
	assert.deepEqual(f.patches, []);
	assert.equal(f.release.name, "Paradev Windows 1.2.3 (r1.2)");
	assert.equal(f.seeded[0].name, "[Current] Paradev Windows 1.2.3 (r2.1)");
});

test("rotation reads beyond the first page", async (t) => {
	const f = fixture(t, false);
	const fillers = Array.from({ length: 105 }, (_, index) => ({
		id: 100 + index,
		tag_name: `windows-v1.2.2-r1.${index + 1}`,
		name: `Paradev Windows 1.2.2 (r1.${index + 1})`,
	}));
	const newer = {
		id: 999,
		tag_name: "windows-v1.2.3-r2.1",
		name: "[Current] Paradev Windows 1.2.3 (r2.1)",
	};
	f.seed([...fillers, newer]);
	assert.equal(await f.publish(), "published");
	assert.deepEqual(f.patches, []);
	assert.equal(newer.name, "[Current] Paradev Windows 1.2.3 (r2.1)");
});

test("missing just-published tag fails before any title patch", async (t) => {
	const f = fixture(t, false);
	f.seed([
		{
			id: 1,
			tag_name: "windows-v1.2.2-r1.1",
			name: "[Current] Paradev Windows 1.2.2 (r1.1)",
		},
	]);
	f.setOwnListed(false);
	await assert.rejects(f.publish(), /missing from the release list/);
	assert.deepEqual(f.patches, []);
	assert.equal(f.seeded[0].name, "[Current] Paradev Windows 1.2.2 (r1.1)");
});

test("malformed release list entry fails before any title patch", async (t) => {
	const f = fixture(t, false);
	f.seed([
		{
			id: 1,
			tag_name: "windows-v1.2.2-r1.1",
			name: "[Current] Paradev Windows 1.2.2 (r1.1)",
		},
	]);
	f.setCorruptList(true);
	await assert.rejects(f.publish(), /Invalid release list entry/);
	assert.deepEqual(f.patches, []);
	assert.equal(f.seeded[0].name, "[Current] Paradev Windows 1.2.2 (r1.1)");
});
