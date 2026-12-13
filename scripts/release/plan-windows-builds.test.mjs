import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
	extra = [],
} = {}) {
	const dir = mkdtempSync(join(tmpdir(), "paradev-plan-"));
	try {
		const releases = join(dir, "releases");
		const refs = join(dir, "refs");
		writeFileSync(
			releases,
			JSON.stringify([
				[
					release(tag),
					{ ...release("desktop-v3.0.0"), prerelease: true },
					{ ...release("desktop-v2.0.17"), draft: true },
				],
				extra,
			]),
		);
		writeFileSync(
			refs,
			[
				`${windows}\trefs/heads/release/windows`,
				...(withQol ? [`${qol}\trefs/heads/Paradev-windows-QoL`] : []),
				...markers.map(
					(marker) => `${caller}\trefs/tags/windows-built/${marker}`,
				),
			].join("\n"),
		);
		const output = execFileSync(process.execPath, [script, releases, refs], {
			encoding: "utf8",
			stdio: "pipe",
			env: {
				...process.env,
				FIRST_VERSION: "2.0.16",
				REQUESTED_TAG: requested,
				GITHUB_REF_NAME: branch,
				GITHUB_SHA: caller,
				GITHUB_EVENT_NAME:
					branch === "main"
						? requested
							? "workflow_dispatch"
							: "schedule"
						: "push",
			},
		});
		assert.ok(output.startsWith("builds="));
		return JSON.parse(output.slice(7));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("scheduler takes source from both integration refs and ignores the main SHA", () => {
	assert.deepEqual(plan(), expected);
	assert.deepEqual(plan({ withQol: false }), [expected[0]]);
});
test("push uses the triggering commit only for its own edition", () => {
	assert.deepEqual(plan({ branch: "release/windows" }), [
		{ ...expected[0], windows_commit: caller },
	]);
	assert.deepEqual(plan({ branch: "Paradev-windows-QoL" }), [
		{ ...expected[1], qol_commit: caller },
	]);
});
test("exact successful builds are skipped independently", () => {
	const markers = [`stable/${tag}/${windows}`];
	assert.deepEqual(plan({ markers }), [expected[1]]);
	markers.push(`qol/${tag}/${windows}/${qol}`);
	assert.deepEqual(plan({ markers }), []);
	assert.deepEqual(plan({ markers, requested: tag }), expected);
});
test("hourly check backfills missed tags without rebuilding earlier releases", () => {
	const extra = [release("desktop-v2.0.20"), release("desktop-v2.0.19")];
	const markers = [tag, `qol/${tag}/${windows}/${caller}`];
	assert.deepEqual(
		plan({ extra, markers }).map((build) => build.tag),
		[
			"desktop-v2.0.19",
			"desktop-v2.0.19",
			"desktop-v2.0.20",
			"desktop-v2.0.20",
		],
	);
});
test("manual request must identify a published stable tag", () => {
	assert.throws(
		() => plan({ requested: "desktop-v3.0.0" }),
		/No published stable desktop/,
	);
});
