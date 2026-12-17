import assert from "node:assert/strict";
import { test } from "node:test";
import { windowsChangedPaths } from "./windows-changed-paths.mjs";
import {
	formatWindowsBuildRecord,
	windowsBuildId,
} from "./windows-release-notes.mjs";

const windows = "a".repeat(40);
const qol = "b".repeat(40);
const oldWindows = "c".repeat(40);
const oldQol = "d".repeat(40);

const releases = [
	{ tag_name: "desktop-v2.0.19", published_at: "2026-01-01" },
	{ tag_name: "desktop-v2.0.16", published_at: "2026-01-01" },
	{ tag_name: "desktop-v9.9.9", prerelease: true, published_at: "2026-01-01" },
];
const refsText = [
	`${windows}\trefs/heads/release/windows`,
	`${qol}\trefs/heads/Paradev-windows-QoL`,
].join("\n");

const details = (windowsSha, qolSha) =>
	"## Build details\n" +
	`- Upstream desktop-v2.0.19 (\`${"e".repeat(40)}\`)\n` +
	`- Windows integration \`${windowsSha}\`\n` +
	(qolSha ? `- QoL \`${qolSha}\`\n` : "");
const published = [
	{
		tag_name: "windows-v2.0.19",
		target_commitish: oldWindows,
		body: details(oldWindows),
		published_at: "2026-01-01",
	},
	{
		tag_name: "windows-qol-v2.0.19",
		target_commitish: oldQol,
		body: details(oldWindows, oldQol),
		prerelease: true,
		published_at: "2026-01-01",
	},
];

test("diffs since the last shipped build record, not the tag target", () => {
	const shippedWindows = "e".repeat(40);
	const record = {
		upstream: "f".repeat(40),
		windows: shippedWindows,
		qol: null,
		date: "2026-12-17",
	};
	record.id = windowsBuildId(record);
	const withRecord = [
		{ ...published[0], body: formatWindowsBuildRecord(record) },
		{ ...published[1], body: details(shippedWindows, oldQol) },
	];
	const result = windowsChangedPaths({
		releases,
		published: withRecord,
		refsText,
		diff: fakeDiff({
			[`${shippedWindows}..${windows}`]: ["apps/desktop/src/new.tsx"],
			[`${oldQol}..${qol}`]: [],
		}),
	});
	assert.deepEqual(result, {
		stable: ["apps/desktop/src/new.tsx"],
		qol: ["apps/desktop/src/new.tsx"],
	});
});

function fakeDiff(map) {
	return (from, to) => {
		const hit = map[`${from}..${to}`];
		if (!hit) throw new Error("unexpected diff");
		return hit;
	};
}

test("reports per-edition paths since the published targets", () => {
	const result = windowsChangedPaths({
		releases,
		published,
		refsText,
		diff: fakeDiff({
			[`${oldWindows}..${windows}`]: ["apps/desktop/src/x.tsx"],
			[`${oldQol}..${qol}`]: ["providers/muse/src/index.ts"],
		}),
	});
	assert.deepEqual(result, {
		stable: ["apps/desktop/src/x.tsx"],
		qol: ["providers/muse/src/index.ts", "apps/desktop/src/x.tsx"],
	});
});

test("missing editions and unreadable diffs stay empty", () => {
	assert.deepEqual(
		windowsChangedPaths({ releases, published: [], refsText, diff: fakeDiff({}) }),
		{ stable: [], qol: [] },
	);
	assert.deepEqual(
		windowsChangedPaths({
			releases,
			published,
			refsText,
			diff: () => {
				throw new Error("unknown object");
			},
		}),
		{ stable: [], qol: [] },
	);
});

test("unchanged tips diff nothing", () => {
	const same = [
		{
			tag_name: "windows-v2.0.19",
			target_commitish: windows,
			published_at: "2026-01-01",
		},
		{
			tag_name: "windows-qol-v2.0.19",
			target_commitish: qol,
			prerelease: true,
			published_at: "2026-01-01",
		},
	];
	assert.deepEqual(
		windowsChangedPaths({ releases, published: same, refsText, diff: fakeDiff({}) }),
		{ stable: [], qol: [] },
	);
});
