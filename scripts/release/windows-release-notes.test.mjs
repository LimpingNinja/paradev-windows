import assert from "node:assert/strict";
import { test } from "node:test";

import * as releaseNotes from "./windows-release-notes.mjs";
import {
	parseReleaseTag,
	windowsReleaseNotes,
} from "./windows-release-notes.mjs";

const sha = (n) => n.toString(16).padStart(40, "0");
const UP_OLD = sha(0xaa);
const UP = sha(0xab);
const WIN_OLD = sha(0xba);
const WIN = sha(0xbb);
const QOL_OLD = sha(0xca);
const QOL = sha(0xcb);
const REPO = "LimpingNinja/paradev-windows";

const body = ({ upstreamTag, upstream = UP_OLD, windows = WIN_OLD, qol }) =>
	[
		"notes",
		`- Upstream ${upstreamTag} (\`${upstream}\`)`,
		`- Windows integration \`${windows}\``,
		...(qol ? [`- QoL \`${qol}\``] : []),
	].join("\n");

const rel = (tagName, extra = {}) => ({
	tagName,
	isDraft: false,
	publishedAt: "2026-01-01T00:00:00Z",
	...extra,
});

function makeExec({
	list = [],
	bodies = {},
	known = new Set([UP, WIN, QOL, WIN_OLD, QOL_OLD, UP_OLD]),
	ancestors = new Set([
		`${WIN_OLD}<${WIN}`,
		`${QOL_OLD}<${QOL}`,
		`${UP_OLD}<${UP}`,
	]),
	logs = {},
	patches = null,
	tree = [],
} = {}) {
	return async (file, args) => {
		if (file === "gh" && args[1] === "list") return JSON.stringify(list);
		if (file === "gh" && args[1] === "view") {
			const found = bodies[args[2]];
			if (!found) throw new Error("release not found");
			return JSON.stringify({
				body: found,
				isDraft: false,
				publishedAt: "2026-01-01T00:00:00Z",
			});
		}
		if (file === "git" && args[0] === "cat-file") {
			if (args[2].includes(":")) {
				if (tree.includes(args[2].slice(41))) return "";
				throw new Error("missing path");
			}
			if (known.has(args[2].slice(0, 40))) return "";
			throw new Error("missing");
		}
		if (file === "git" && args[0] === "merge-base") {
			if (ancestors.has(`${args[2]}<${args[3]}`)) return "";
			throw new Error("not ancestor");
		}
		if (file === "git" && (args[0] === "rev-list" || args[0] === "log")) {
			const range = args.find((arg) => arg.includes(".."));
			const commits = logs[range] ?? [];
			if (args[0] === "rev-list") return `${commits.length}\n`;
			const max = Number(
				args.find((arg) => arg.startsWith("--max-count="))?.slice(12),
			);
			return commits
				.slice(0, max)
				.map((commit) => `${commit.sha}\u001f${commit.subject}`)
				.join("\u001e");
		}
		if (file === "git" && args[0] === "show") {
			if (patches !== null && args[1] === `${QOL}:QoL-Features/patches.md`) {
				return patches;
			}
			throw new Error("pathspec");
		}
		if (file === "git" && args[0] === "ls-tree") return tree.join("\n");
		throw new Error(`unexpected ${file} ${args.join(" ")}`);
	};
}

const baseInput = {
	repository: REPO,
	runId: "123",
	upstreamTag: "desktop-v2.0.17",
	upstreamCommit: UP,
	windowsCommit: WIN,
	qolCommit: "",
	tag: "windows-v2.0.17",
};
const qolInput = {
	...baseInput,
	qolCommit: QOL,
	tag: "windows-qol-v2.0.17",
};
const prevBase = {
	list: [rel("windows-v2.0.16-r2.0")],
	bodies: {
		"windows-v2.0.16-r2.0": body({ upstreamTag: "desktop-v2.0.16" }),
	},
};

test("canonical and legacy tags parse, and no tag generator is exported", () => {
	assert.equal("windowsReleaseTag" in releaseNotes, false);
	assert.deepEqual(parseReleaseTag("windows-v2.0.16"), {
		qol: false,
		version: "2.0.16",
		key: [2, 0, 16, 0, 0],
	});
	assert.deepEqual(parseReleaseTag("windows-qol-v2.0.16"), {
		qol: true,
		version: "2.0.16",
		key: [2, 0, 16, 0, 0],
	});
	assert.equal(parseReleaseTag("windows-v2.0.16-r23.1").qol, false);
	assert.equal(parseReleaseTag("windows-qol-v2.0.16-r25.1").qol, true);
	assert.equal(parseReleaseTag("windows-v2.0.16-rev000023.001").qol, false);
	assert.equal(parseReleaseTag("windows-v2.0.16-rev000023.001-qol").qol, true);
	assert.equal(parseReleaseTag("windows-v2.0.16-r23"), null);
	assert.equal(parseReleaseTag("desktop-v2.0.16"), null);
	assert.equal(parseReleaseTag(undefined), null);
});

test("base notes group changes by type with scope, links and upstream diff", async () => {
	const exec = makeExec({
		...prevBase,
		logs: {
			[`${WIN_OLD}..${WIN}`]: [
				{ sha: sha(1), subject: "feat(windows): add tray icon" },
				{ sha: sha(2), subject: "fix: stop crash on sleep" },
				{ sha: sha(1), subject: "feat(windows): add tray icon" },
				{ sha: sha(3), subject: "tidy the readme wording" },
			],
			[`${UP_OLD}..${UP}`]: [
				{ sha: sha(9), subject: "feat(chat): add pinned chats" },
				{ sha: sha(10), subject: "fix(chat): keep older pages" },
			],
		},
	});
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.match(notes, /## Changes in this release/);
	assert.match(
		notes,
		/#### \(feat\)\n\n- windows: add tray icon \[`0000000`\]\(https:\/\/github\.com\/LimpingNinja\/paradev-windows\/commit\/0{39}1\)/,
	);
	assert.match(notes, /#### \(fix\)/);
	assert.match(notes, /#### \(other\)\n\n- tidy the readme wording/);
	assert.equal(notes.match(/add tray icon/g).length, 1);
	assert.match(
		notes,
		/ParadevAI\/Paradev\/compare\/desktop-v2\.0\.16\.\.\.desktop-v2\.0\.17/,
	);
	assert.match(notes, /ParadevAI\/Paradev\/releases\/tag\/desktop-v2\.0\.17/);
	assert.match(
		notes,
		/### Upstream[\s\S]*#### \(feat\)\n\n- chat: add pinned chats \[`0000000`\]\(https:\/\/github\.com\/ParadevAI\/Paradev\/commit\/0{39}9\)/,
	);
	assert.match(
		notes,
		/### Upstream[\s\S]*#### \(fix\)\n\n- chat: keep older pages/,
	);
	assert.match(notes, /## Build details\n\n- Upstream desktop-v2\.0\.17/);
	assert.match(notes, /installer is unsigned/);
	assert.match(
		notes,
		new RegExp(`^- Upstream desktop-v2\\.0\\.17 \\(\`${UP}\`\\)$`, "m"),
	);
	assert.match(notes, new RegExp(`^- Windows integration \`${WIN}\`$`, "m"));
	assert.match(notes, /actions\/runs\/123/);
	assert.doesNotMatch(notes, /This includes the following patches/);
	assert.ok(
		notes.startsWith(
			"## Windows\n\n> **NOTICE** — This is the standard Windows edition.",
		),
	);
	assert.ok(
		notes.includes(
			`[Windows QoL 2.0.17](https://github.com/${REPO}/releases/tag/windows-qol-v2.0.17)`,
		),
	);
	assert.match(notes, /only upstream Paradev and Windows fixes/);
});

test("commit subjects cannot inject markdown links or html", async () => {
	const exec = makeExec({
		...prevBase,
		logs: {
			[`${WIN_OLD}..${WIN}`]: [
				{
					sha: sha(4),
					subject: "fix(x): [click](https://evil) `code` <script>",
				},
			],
		},
	});
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.doesNotMatch(notes, /\[click\]\(https:\/\/evil\)/);
	assert.doesNotMatch(notes, /<script>/);
	assert.match(notes, /\\\[click\\\]\\\(https:\/\/evil\\\)/);
});

test("no comparable baseline yields no invented change list", async () => {
	const notes = await windowsReleaseNotes(baseInput, { exec: makeExec() });
	assert.match(
		notes,
		/No earlier published release with comparable provenance/,
	);
	assert.doesNotMatch(notes, /#### \(/);
	assert.doesNotMatch(notes, /### Upstream/);
	assert.match(notes, /actions\/runs\/123/);
});

test("historical Windows main provenance is a valid baseline", async () => {
	const exec = makeExec({
		list: [rel("windows-v2.0.16-r2.0")],
		bodies: {
			"windows-v2.0.16-r2.0": [
				`- Upstream desktop-v2.0.16 (\`${UP_OLD}\`)`,
				`- Windows main \`${WIN_OLD}\``,
			].join("\n"),
		},
		logs: {
			[`${WIN_OLD}..${WIN}`]: [{ sha: sha(11), subject: "fix: from main era" }],
		},
	});
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.match(notes, /#### \(fix\)\n\n- from main era/);
});

test("provenance comes from the final Build details section when present", async () => {
	const stray = sha(0xdd);
	const logs = {
		[`${WIN_OLD}..${WIN}`]: [
			{ sha: sha(12), subject: "fix: from build details" },
		],
	};
	const exec = makeExec({
		list: [rel("windows-v2.0.16-r2.0")],
		bodies: {
			"windows-v2.0.16-r2.0": [
				"## Changes in this release",
				`- Windows integration \`${stray}\``,
				"## Build details",
				`- Upstream desktop-v2.0.16 (\`${UP_OLD}\`)`,
				`- Windows integration \`${WIN_OLD}\``,
			].join("\n"),
		},
		logs,
	});
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.match(notes, /#### \(fix\)\n\n- from build details/);

	const broken = makeExec({
		list: [rel("windows-v2.0.16-r2.0")],
		bodies: {
			"windows-v2.0.16-r2.0": [
				`- Upstream desktop-v2.0.16 (\`${UP_OLD}\`)`,
				`- Windows integration \`${WIN_OLD}\``,
				"## Build details",
				"no provenance in this section",
			].join("\n"),
		},
		logs,
	});
	const fallback = await windowsReleaseNotes(baseInput, { exec: broken });
	assert.match(
		fallback,
		/No earlier published release with comparable provenance/,
	);
});

test("a gh view failure aborts instead of using a stale older baseline", async () => {
	const exec = makeExec({ list: prevBase.list, bodies: {} });
	await assert.rejects(windowsReleaseNotes(baseInput, { exec }), /not found/);
});

test("drafts, current tag, newer tags, other channels and bad provenance are skipped", async () => {
	const exec = makeExec({
		list: [
			rel("windows-v2.0.17"),
			rel("windows-v2.0.17-r1.0"),
			rel("windows-v2.0.18-r1.0"),
			rel("windows-qol-v2.0.16-r9.0"),
			rel("windows-v2.0.16-r3.0", { isDraft: true }),
			rel("windows-v2.0.16-r2.0"),
			rel("windows-v2.0.16-r1.0"),
			rel("random-tag"),
		],
		bodies: {
			"windows-v2.0.16-r2.0": "no provenance here",
			"windows-v2.0.16-r1.0": body({ upstreamTag: "desktop-v2.0.16" }),
		},
		logs: {
			[`${WIN_OLD}..${WIN}`]: [{ sha: sha(5), subject: "ci: cache bun" }],
		},
	});
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.match(notes, /#### \(ci\)\n\n- cache bun/);
});

test("same-version releases are never a comparison baseline", async () => {
	const exec = makeExec({
		list: [rel("windows-v2.0.17"), rel("windows-v2.0.17-r0.9")],
		bodies: {
			"windows-v2.0.17-r0.9": body({
				upstreamTag: "desktop-v2.0.17",
				upstream: UP,
				windows: WIN,
			}),
		},
	});
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.match(
		notes,
		/No earlier published release with comparable provenance/,
	);
	assert.doesNotMatch(notes, /rebuild of the same commits/);
	assert.doesNotMatch(notes, /### Upstream/);
});

test("a previous commit that is not an ancestor is not a baseline", async () => {
	const exec = makeExec({ ...prevBase, ancestors: new Set() });
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.match(
		notes,
		/No earlier published release with comparable provenance/,
	);
});

test("long histories are capped with a comparison link", async () => {
	const many = Array.from({ length: 150 }, (_, index) => ({
		sha: sha(index + 16),
		subject: `fix: item ${index}`,
	}));
	const exec = makeExec({
		...prevBase,
		logs: { [`${WIN_OLD}..${WIN}`]: many },
	});
	const notes = await windowsReleaseNotes(baseInput, { exec });
	assert.equal(notes.match(/^- item \d+/gm).length, 100);
	assert.match(
		notes,
		new RegExp(
			`…and 50 more: \\[full comparison\\]\\(https://github\\.com/${REPO}/compare/${WIN_OLD}\\.\\.\\.${WIN}\\)`,
		),
	);
});

test("QoL notes put the exact-commit patch inventory above grouped changes", async () => {
	const exec = makeExec({
		list: [rel("windows-qol-v2.0.16-r2.0")],
		bodies: {
			"windows-qol-v2.0.16-r2.0": body({
				upstreamTag: "desktop-v2.0.16",
				qol: QOL_OLD,
			}),
		},
		patches:
			"# Static inventory\n- [Native chat]({source}/QoL-Features/MuseCode)\n- [Muse guide](./MuseCode/README.md#setup)\n- [Agent tooling](../docs/agent-tooling.md)\n- [Devin folder](./DevinCode)\n- Quota sidebar\n",
		tree: ["QoL-Features/providers/example.pack.json", "README.md"],
		logs: {
			[`${WIN_OLD}..${WIN}`]: [
				{ sha: sha(6), subject: "fix(windows): repair paths" },
			],
			[`${QOL_OLD}..${QOL}`]: [
				{ sha: sha(6), subject: "fix(windows): repair paths" },
				{ sha: sha(7), subject: "feat(providers): load packs" },
				{ sha: sha(8), subject: "docs(qol): explain packs" },
			],
		},
	});
	const notes = await windowsReleaseNotes(qolInput, {
		exec,
		env: { INCLUDE_PROVIDER_PACKS: "true" },
	});
	const patchesAt = notes.indexOf("## This includes the following patches:");
	assert.match(
		notes,
		/^## Windows QoL\n\n> \*\*NOTICE\*\*.*feature patches listed below.*releases\/latest.*only upstream Paradev and Windows fixes\./,
	);
	const changesAt = notes.indexOf("## Changes in this release");
	assert.ok(patchesAt > -1 && patchesAt < changesAt);
	assert.match(
		notes,
		new RegExp(
			`\\[Native chat\\]\\(https://github\\.com/${REPO}/tree/${QOL}/QoL-Features/MuseCode\\)`,
		),
	);
	assert.match(
		notes,
		new RegExp(
			`\\[Muse guide\\]\\(https://github\\.com/${REPO}/blob/${QOL}/QoL-Features/MuseCode/README\\.md#setup\\)`,
		),
	);
	assert.match(
		notes,
		new RegExp(
			`\\[Agent tooling\\]\\(https://github\\.com/${REPO}/blob/${QOL}/docs/agent-tooling\\.md\\)`,
		),
	);
	assert.match(
		notes,
		new RegExp(
			`\\[Devin folder\\]\\(https://github\\.com/${REPO}/tree/${QOL}/QoL-Features/DevinCode\\)`,
		),
	);
	assert.doesNotMatch(notes, /Static inventory/);
	assert.doesNotMatch(notes, /\{source\}/);
	assert.match(
		notes,
		/To add or restore a provider, download its `\.pack\.json` asset from this release and import it in Settings → Agents → Chat Agent Marketplace\./,
	);
	assert.match(notes, /### Windows[\s\S]*repair paths[\s\S]*### QoL/);
	assert.equal(notes.match(/repair paths/g).length, 1);
	assert.match(notes, /### QoL[\s\S]*#### \(feat\)\n\n- providers: load packs/);
	assert.match(notes, /#### \(docs\)\n\n- qol: explain packs/);
	assert.match(notes, new RegExp(`^- QoL \`${QOL}\`$`, "m"));
});

test("a canonical QoL tag compares only to an earlier-version QoL release", async () => {
	const previous = "windows-v2.0.16-rev000001.001-qol";
	const exec = makeExec({
		list: [
			rel("windows-v2.0.16"),
			rel("windows-v2.0.17-rev000002.001-qol"),
			rel(previous),
			rel("windows-qol-v2.0.15-r1.0"),
		],
		bodies: {
			[previous]: body({ upstreamTag: "desktop-v2.0.16", qol: QOL_OLD }),
		},
		patches: "- Example feature",
		logs: {
			[`${QOL_OLD}..${QOL}`]: [
				{ sha: sha(13), subject: "feat(qol): add example feature" },
			],
		},
	});
	const notes = await windowsReleaseNotes(qolInput, { exec, env: {} });
	assert.match(
		notes,
		/### QoL[\s\S]*#### \(feat\)\n\n- qol: add example feature/,
	);
	assert.doesNotMatch(notes, /rebuild of the same commits/);
});

test("platform QoL without a patch inventory fails instead of publishing wrong notes", async () => {
	await assert.rejects(
		windowsReleaseNotes(qolInput, {
			exec: makeExec(),
			env: { INCLUDE_PROVIDER_PACKS: "true" },
		}),
		/QoL-Features\/patches\.md is missing/,
	);
	await assert.rejects(
		windowsReleaseNotes(qolInput, {
			exec: makeExec({ tree: ["providers/build.ts"] }),
			env: {},
		}),
		/QoL-Features\/patches\.md is missing/,
	);
});

test("pack assets are mentioned only when the env flag enables them", async () => {
	const notes = await windowsReleaseNotes(qolInput, {
		exec: makeExec({
			patches: "- Native chat\n",
			tree: ["providers/build.ts", "packs/example.pack.json"],
		}),
		env: {},
	});
	assert.doesNotMatch(notes, /Chat Agent Marketplace/);
	assert.doesNotMatch(notes, /\.pack\.json` asset/);
	assert.match(notes, /## This includes the following patches:/);
});

test("pre-platform QoL replay may lack a patch inventory", async () => {
	const notes = await windowsReleaseNotes(qolInput, {
		exec: makeExec({ tree: ["QoL-Features/MuseCode/README.md"] }),
		env: {},
	});
	assert.doesNotMatch(notes, /This includes the following patches/);
	assert.match(notes, /## Build details/);
});

test("patch inventory is never silently truncated or partly dropped", async () => {
	const many = Array.from({ length: 201 }, (_, i) => `- patch ${i}`).join("\n");
	await assert.rejects(
		windowsReleaseNotes(qolInput, {
			exec: makeExec({ patches: many }),
			env: {},
		}),
		/over the 200 line limit/,
	);
	await assert.rejects(
		windowsReleaseNotes(qolInput, {
			exec: makeExec({ patches: "- one\nplain text line\n" }),
			env: {},
		}),
		/non-bullet line/,
	);
});

test("invalid provenance and channel mismatches are rejected", async () => {
	const exec = makeExec();
	await assert.rejects(
		windowsReleaseNotes({ ...baseInput, windowsCommit: "xyz" }, { exec }),
		/Invalid Windows release provenance/,
	);
	await assert.rejects(
		windowsReleaseNotes({ ...qolInput, tag: "windows-v2.0.17-r1.0" }, { exec }),
		/Invalid Windows release provenance/,
	);
	await assert.rejects(
		windowsReleaseNotes(
			{ ...baseInput, upstreamTag: "desktop-v2.0.16" },
			{ exec },
		),
		/Invalid Windows release provenance/,
	);
});
test("last shipped build reads the released 2.0.19 Build details per edition", () => {
	const { lastShippedBuild } = releaseNotes;
	// Exact Build details blocks from the published 2.0.19 releases.
	// Neither body carries a hidden build record yet.
	const stableBody = [
		"## Build details",
		"- Upstream desktop-v2.0.19 (`92f622bd186137bd508bb585024fadff536f0200`)",
		"- Windows integration `46b45876fd644e6e25eaff340dcf3b74ad7a208e`",
	].join("\n");
	const qolBody = [
		"## Build details",
		"- Upstream desktop-v2.0.19 (`92f622bd186137bd508bb585024fadff536f0200`)",
		"- Windows integration `46b45876fd644e6e25eaff340dcf3b74ad7a208e`",
		"- QoL `6465f261ab75d56dffd706cb6852a9b8f2687b14`",
	].join("\n");
	assert.deepEqual(
		lastShippedBuild({ tag_name: "windows-v2.0.19", body: stableBody }),
		{
			upstream: "92f622bd186137bd508bb585024fadff536f0200",
			windows: "46b45876fd644e6e25eaff340dcf3b74ad7a208e",
			qol: null,
		},
	);
	assert.deepEqual(
		lastShippedBuild({ tag_name: "windows-qol-v2.0.19", body: qolBody }),
		{
			upstream: "92f622bd186137bd508bb585024fadff536f0200",
			windows: "46b45876fd644e6e25eaff340dcf3b74ad7a208e",
			qol: "6465f261ab75d56dffd706cb6852a9b8f2687b14",
		},
	);
	// A QoL body without its own QoL line has no usable baseline.
	assert.equal(
		lastShippedBuild({ tag_name: "windows-qol-v2.0.19", body: stableBody }),
		null,
	);
	// A tampered hidden record throws instead of yielding a guess.
	const record = {
		upstream: "92f622bd186137bd508bb585024fadff536f0200",
		windows: "46b45876fd644e6e25eaff340dcf3b74ad7a208e",
		qol: null,
		date: "2026-12-17",
	};
	record.id = releaseNotes.windowsBuildId(record);
	const tampered = releaseNotes
		.formatWindowsBuildRecord(record)
		.replace(record.id, "b-0000000000");
	assert.throws(
		() =>
			lastShippedBuild({ tag_name: "windows-v2.0.19", body: tampered }),
		/Invalid Windows build record/,
	);
});
