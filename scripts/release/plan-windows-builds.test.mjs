import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	formatWindowsBuildRecord,
	windowsBuildId,
} from "./windows-release-notes.mjs";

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
	{
		tag,
		windows_commit: windows,
		qol_commit: "",
		channel: "stable",
		mode: "new",
	},
	{
		tag,
		windows_commit: windows,
		qol_commit: qol,
		channel: "qol",
		mode: "new",
	},
];

function planRaw({
	branch = "main",
	requested = "",
	markers = [],
	withQol = true,
	event = requested ? "workflow_dispatch" : "schedule",
	local = [],
	withWindows = true,
	changes = null,
	validated = {
		"release/windows": windows,
		"Paradev-windows-QoL": qol,
	},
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
		if (changes || validated) {
			const changesPath = join(dir, "changes");
			writeFileSync(
				changesPath,
				JSON.stringify(changes ?? { stable: [], qol: [] }),
			);
			args.push(changesPath);
		}
		if (validated) {
			const validatedPath = join(dir, "validated");
			writeFileSync(validatedPath, JSON.stringify(validated));
			args.push(validatedPath);
		}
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
		const lines = Object.fromEntries(
			output
				.trim()
				.split("\n")
				.map((line) => {
					const at = line.indexOf("=");
					return [line.slice(0, at), line.slice(at + 1)];
				}),
		);
		assert.equal(lines.version, "2.0.16");
		return {
			builds: JSON.parse(lines.builds),
			changed: JSON.parse(lines.changed),
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function plan(options) {
	return planRaw(options).builds;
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

test("every edition needs exact successful validation for its own tips", () => {
	assert.deepEqual(plan({ validated: null }), []);
	assert.deepEqual(plan({ validated: {} }), []);
	assert.deepEqual(plan({ validated: { "release/windows": windows } }), [
		expected[0],
	]);
	assert.deepEqual(plan({ validated: { "Paradev-windows-QoL": qol } }), []);
	assert.deepEqual(
		plan({ validated: { "release/windows": caller, "Paradev-windows-QoL": qol } }),
		[],
	);
	assert.deepEqual(
		plan({ event: "workflow_run", validated: { "release/windows": windows } }),
		[expected[0]],
	);
	assert.deepEqual(plan({ requested: tag, validated: null }), []);
	assert.deepEqual(
		plan({ event: "workflow_dispatch", validated: null }),
		[],
	);
});

const detailsBody = (windowsSha, qolSha) =>
	"## Build details\n" +
	`- Upstream desktop-v2.0.16 (\`${"e".repeat(40)}\`)\n` +
	`- Windows integration \`${windowsSha}\`\n` +
	(qolSha ? `- QoL \`${qolSha}\`\n` : "");

test("same-version detection needs a product change since the last shipped build", () => {
	const local = [
		{ ...stable, target_commitish: caller, body: detailsBody(caller) },
		{
			...preview,
			target_commitish: qol,
			body: detailsBody(caller, qol),
		},
	];
	const docsOnly = planRaw({
		local,
		changes: {
			stable: ["docs/x.md", ".github/workflows/ci.yml", "a/b.test.ts"],
			qol: [],
		},
	});
	assert.deepEqual(docsOnly, {
		builds: [],
		changed: { stable: false, qol: false },
	});

	const product = { stable: ["apps/desktop/src/x.tsx"], qol: [] };
	const chosen = planRaw({ local, changes: product });
	assert.deepEqual(chosen.changed, { stable: true, qol: false });
	assert.deepEqual(chosen.builds, [{ ...expected[0], mode: "changed" }]);

	const skills = planRaw({
		local,
		changes: {
			stable: [],
			qol: [
				"plugins/muse/skills/delegate/SKILL.md",
				"providers/muse/skills/review/SKILL.md",
			],
		},
	});
	assert.deepEqual(skills.changed, { stable: false, qol: true });
	assert.deepEqual(skills.builds, [{ ...expected[1], mode: "changed" }]);
});

test("a build already shipped on the release is not planned again", () => {
	const shipped = (qolBuild) => {
		const record = {
			upstream: "e".repeat(40),
			windows,
			qol: qolBuild ? qol : null,
			date: "2026-12-17",
		};
		record.id = windowsBuildId(record);
		return formatWindowsBuildRecord(record);
	};
	const local = [
		{ ...stable, target_commitish: caller, body: shipped(false) },
		{ ...preview, target_commitish: caller, body: shipped(true) },
	];
	const result = planRaw({
		local,
		changes: {
			stable: ["apps/desktop/src/x.tsx"],
			qol: ["providers/muse/src/x.ts"],
		},
	});
	assert.deepEqual(result, {
		builds: [],
		changed: { stable: false, qol: false },
	});
});

test("unchanged tips never count as changed product", () => {
	const local = [
		{ ...stable, target_commitish: windows, body: detailsBody(windows) },
		{
			...preview,
			target_commitish: qol,
			body: detailsBody(windows, qol),
		},
	];
	const result = planRaw({
		local,
		changes: { stable: ["apps/desktop/src/x.tsx"], qol: ["providers/x.ts"] },
		policy: "replace",
	});
	assert.deepEqual(result, {
		builds: [],
		changed: { stable: false, qol: false },
	});
});

test("qol baseline never borrows the stable windows sha", () => {
	const local = [
		{ ...stable, target_commitish: windows, body: detailsBody(windows) },
		{
			...preview,
			target_commitish: qol,
			body: detailsBody(caller, qol),
		},
	];
	const result = planRaw({
		local,
		changes: { stable: [], qol: ["apps/desktop/src/win.ts"] },
	});
	assert.deepEqual(result.changed, { stable: false, qol: true });
	assert.deepEqual(result.builds, [{ ...expected[1], mode: "changed" }]);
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
