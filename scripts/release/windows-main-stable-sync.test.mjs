import assert from "node:assert/strict";
import { test } from "node:test";
import {
	composeReadme,
	planMainSync,
	splitReadme,
} from "./windows-main-stable-sync.mjs";

const oldSha = "a".repeat(40);
const newSha = "b".repeat(40);
const upstreamOld = "# Paradev\n\nOld body.\n";
const upstreamNew = "# Paradev\n\nNew body.\n";
const prefixFor = (tag, sha) =>
	`<!-- paradev-windows:intro -->\n# Paradev on Windows\n\nFork notes.\n<!-- paradev-windows:base ${tag} ${sha} -->\n<!-- /paradev-windows:intro -->`;
const readmeFor = (tag, sha, body) => `${prefixFor(tag, sha)}\n\n${body}`;

test("readme split and compose change only the base record", () => {
	const parsed = splitReadme(readmeFor("desktop-v2.0.16", oldSha, upstreamOld));
	assert.equal(parsed.baseTag, "desktop-v2.0.16");
	assert.equal(parsed.baseCommit, oldSha);
	assert.equal(parsed.suffix, upstreamOld);
	const next = composeReadme(
		parsed.prefix,
		"desktop-v2.0.19",
		newSha,
		upstreamNew,
	);
	assert.equal(next, readmeFor("desktop-v2.0.19", newSha, upstreamNew));
});

test("readme contract rejects missing markers or records", () => {
	assert.equal(splitReadme("# Paradev\n"), null);
	assert.equal(
		splitReadme(
			`<!-- paradev-windows:intro -->\nno record\n<!-- /paradev-windows:intro -->\n\n${upstreamOld}`,
		),
		null,
	);
	assert.equal(
		splitReadme(`${prefixFor("desktop-v2.0.16", oldSha)}\n${upstreamOld}`),
		null,
	);
});

const baseState = {
	latestTag: "desktop-v2.0.19",
	latestTagCommit: newSha,
	baseTag: "desktop-v2.0.16",
	baseTagCommit: oldSha,
	mainOnlyPaths: ["README.md", ".github/workflows/build-upstream-windows.yml"],
	readme: {
		...splitReadme(readmeFor("desktop-v2.0.16", oldSha, upstreamOld)),
		suffixIsBaseReadme: true,
	},
};

test("syncs a clean main to a newer stable tag", () => {
	assert.deepEqual(planMainSync(baseState), {
		action: "sync",
		from: "desktop-v2.0.16",
		to: "desktop-v2.0.19",
		toCommit: newSha,
	});
});

test("already synced main is a no-op", () => {
	const state = {
		...baseState,
		baseTag: "desktop-v2.0.19",
		baseTagCommit: newSha,
		readme: {
			...splitReadme(readmeFor("desktop-v2.0.19", newSha, upstreamNew)),
			suffixIsBaseReadme: true,
		},
	};
	assert.equal(planMainSync(state).action, "none");
});

test("unrelated main changes abort instead of being discarded", () => {
	const state = {
		...baseState,
		mainOnlyPaths: [...baseState.mainOnlyPaths, "apps/desktop/src/x.ts"],
	};
	const plan = planMainSync(state);
	assert.equal(plan.action, "abort");
	assert.match(plan.reason, /apps\/desktop\/src\/x\.ts/);
});

test("edited upstream body or a downgrade aborts", () => {
	assert.equal(
		planMainSync({
			...baseState,
			readme: { ...baseState.readme, suffixIsBaseReadme: false },
		}).action,
		"abort",
	);
	assert.equal(
		planMainSync({ ...baseState, latestTag: "desktop-v2.0.15" }).action,
		"abort",
	);
	assert.equal(
		planMainSync({ ...baseState, latestTag: "desktop-v2.1.0-beta.1" }).action,
		"abort",
	);
});
