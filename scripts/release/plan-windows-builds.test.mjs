import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const windows = "a".repeat(40);
const qol = "b".repeat(40);
const caller = "c".repeat(40);
const tag = "desktop-v2.0.16";
const script = fileURLToPath(
	new URL("./plan-windows-builds.mjs", import.meta.url),
);
const release = (version) => ({
	tag_name: version,
	published_at: "2026-01-01",
});
const expected = [
	{ tag, windows_commit: windows, qol_commit: "", channel: "stable" },
	{ tag, windows_commit: windows, qol_commit: qol, channel: "qol" },
];

function plan({
	branch = "main",
	requested = "",
	markers = [],
	withQol = true,
	event = requested ? "workflow_dispatch" : "schedule",
	local = [],
	withWindows = true,
} = {}) {
	const dir = mkdtempSync(join(process.cwd(), "paradev-plan-"));
	try {
		const releases = join(dir, "releases");
		const refs = join(dir, "refs");
		writeFileSync(
			releases,
			JSON.stringify([
				[
					release("desktop-v2.0.9"),
					{ tag_name: "desktop-v4.0.0" },
					{ ...release("desktop-v3.0.0"), prerelease: true },
					{ ...release("desktop-v2.0.17"), draft: true },
				],
				[release(tag), release("desktop-v1.9.99")],
			]),
		);
		writeFileSync(
			refs,
			[
				...(withWindows ? [`${windows}\trefs/heads/release/windows`] : []),
				...(withQol ? [`${qol}\trefs/heads/Paradev-windows-QoL`] : []),
				...markers.map(
					(marker) => `${caller}\trefs/tags/windows-built/${marker}`,
				),
			].join("\n"),
		);
		const editions = join(dir, "editions");
		writeFileSync(editions, JSON.stringify([[], local]));
		const args = [script, releases, refs, editions];
		const output = execFileSync(process.execPath, args, {
			encoding: "utf8",
			stdio: "pipe",
			env: {
				...process.env,
				GITHUB_REF_TYPE: "branch",
				REQUESTED_TAG: requested,
				GITHUB_REF_NAME: branch,
				GITHUB_SHA: caller,
				GITHUB_EVENT_NAME: event,
			},
		});
		const [builds, ...rest] = output.split("\n");
		assert.deepEqual(rest, ["version=2.0.16", ""]);
		assert.ok(builds.startsWith("builds="));
		return JSON.parse(builds.slice(7));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const stable = release("windows-v2.0.16");
const preview = { ...release("windows-qol-v2.0.16"), prerelease: true };

test("selects only the highest stable version across pages despite markers", () => {
	const markers = [
		tag,
		`stable/${tag}/${windows}`,
		`qol/${tag}/${windows}/${qol}`,
	];
	assert.deepEqual(plan({ markers }), expected);
});

test("requires both branches even for one missing edition", () => {
	assert.throws(() => plan({ withWindows: false }), /Missing branch release/);
	assert.throws(
		() => plan({ withQol: false, local: [preview] }),
		/Missing branch Paradev-windows-QoL/,
	);
});

test("pushes and non-main dispatches never build", () => {
	for (const branch of ["main", "release/windows", "Paradev-windows-QoL"]) {
		assert.deepEqual(plan({ branch, event: "push", withQol: false }), []);
	}
	assert.deepEqual(plan({ branch: "release/windows", requested: tag }), []);
	assert.deepEqual(plan({ event: "pull_request" }), []);
});

test("published canonical editions skip independently of branch tips", () => {
	assert.deepEqual(plan({ local: [{ ...stable, target_commitish: caller }] }), [
		expected[1],
	]);
	assert.deepEqual(plan({ local: [preview] }), [expected[0]]);
});

test("manual dispatch accepts only latest and cannot force a rebuild", () => {
	assert.deepEqual(plan({ requested: tag }), expected);
	assert.deepEqual(plan({ requested: tag, local: [stable, preview] }), []);
	assert.throws(() => plan({ requested: "desktop-v2.0.9" }), /latest stable/);
});

test("drafts, unpublished releases and revision tags do not count", () => {
	const local = [
		{ ...stable, draft: true },
		{ ...preview, published_at: null },
		release("windows-v2.0.16-r1.2"),
	];
	assert.deepEqual(plan({ local }), expected);
});

test("a newer published Windows edition blocks downgrades", () => {
	for (const name of [
		"windows-v2.1.0",
		"windows-qol-v2.0.17",
		"windows-v2.0.17-rev000002.001-qol",
	]) {
		assert.deepEqual(plan({ requested: tag, local: [release(name)] }), []);
	}
});
