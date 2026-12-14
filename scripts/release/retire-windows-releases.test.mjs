import assert from "node:assert/strict";
import { test } from "node:test";
import { retireWindowsReleases } from "./retire-windows-releases.mjs";

function release(version, qol = false) {
	const exe = `Paradev-${version}-x64.exe`;
	const files = [
		exe,
		`${exe}.blockmap`,
		"latest.yml",
		"superset-win32-x64.tar.gz",
	];
	if (qol) files.push("demo.pack.json", "provider-author-kit.zip");
	return {
		tag_name: `windows-${qol ? "qol-" : ""}v${version}`,
		name: `Paradev Windows ${qol ? "QoL " : ""}${version}`,
		target_commitish: "a".repeat(40),
		draft: false,
		prerelease: qol,
		published_at: "2026-12-13T00:00:00Z",
		assets: files.map((name) => ({ name, state: "uploaded", size: 1 })),
	};
}

function fixture() {
	const stable = release("2.0.10"),
		qol = release("2.0.10", true);
	const old = [release("2.0.9"), release("2.0.9", true)];
	const pages = [[stable, qol], [...old]];
	const deleted = [];
	const gh = (args) => {
		if (args[0] === "release") {
			assert.equal(args[1], "delete");
			assert.ok(args.includes("--cleanup-tag"));
			deleted.push(args[2]);
			return "";
		}
		assert.equal(args[0], "api");
		if (args[1].endsWith("/latest")) return JSON.stringify(stable);
		if (args[1].includes("git/ref/tags/"))
			return JSON.stringify({
				object: { type: "commit", sha: stable.target_commitish },
			});
		assert.ok(args.includes("--paginate"));
		return JSON.stringify(pages);
	};
	return {
		run: () => retireWindowsReleases("2.0.10", gh),
		stable,
		qol,
		old,
		pages,
		deleted,
	};
}

test("remove only older published Windows editions and their tags", () => {
	const f = fixture();
	f.pages.push([
		release("2.1.0"),
		{ ...release("1.0.0"), draft: true },
		{ ...release("1.0.0"), tag_name: "desktop-v1.0.0" },
		{ ...release("1.0.0"), name: "A different project" },
	]);
	f.run();
	assert.deepEqual(
		f.deleted,
		f.old.map((item) => item.tag_name),
	);
});
test("preserve both previous downloads if the new pair is incomplete", () => {
	for (const modify of [
		(f) => f.pages[0].pop(),
		(f) => f.qol.assets.pop(),
		(f) => (f.stable.assets[0].size = 0),
		(f) => (f.qol.draft = true),
	]) {
		const f = fixture();
		modify(f);
		assert.throws(f.run, /Missing published|Incomplete assets/);
		assert.deepEqual(f.deleted, []);
	}
});
test("check every old tag before deleting any release", () => {
	const f = fixture();
	f.old[1].target_commitish = "b".repeat(40);
	assert.throws(f.run, /Unexpected tag target/);
	assert.deepEqual(f.deleted, []);
});
test("a repeat check of the same pair does nothing", () => {
	const f = fixture();
	f.pages.pop();
	f.run();
	assert.deepEqual(f.deleted, []);
});
