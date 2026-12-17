import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compareKeys } from "./windows-release-notes.mjs";
import { latestStableVersion } from "./windows-changed-paths.mjs";

export const INTRO_START = "<!-- paradev-windows:intro -->";
export const INTRO_END = "<!-- /paradev-windows:intro -->";
const BASE_RECORD = /^<!-- paradev-windows:base (desktop-v\d+\.\d+\.\d+) ([0-9a-f]{40}) -->$/m;
const STABLE_TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;

export const PRESERVED_PATHS = [
	"README.md",
	".github/workflows/build-upstream-windows.yml",
];

/**
 * Split a main README into the fork prefix and the upstream body.
 * The prefix starts with the intro marker and ends with the closing
 * marker plus two LF bytes. Returns null when the contract is broken.
 */
export function splitReadme(text) {
	const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
	if (!body.startsWith(INTRO_START)) return null;
	const endAt = body.indexOf(INTRO_END);
	if (endAt < 0) return null;
	const prefixEnd = endAt + INTRO_END.length;
	if (!body.startsWith("\n\n", prefixEnd)) return null;
	const prefix = body.slice(0, prefixEnd);
	const records = [...prefix.matchAll(new RegExp(BASE_RECORD.source, "gm"))];
	if (records.length !== 1) return null;
	return {
		prefix,
		baseTag: records[0][1],
		baseCommit: records[0][2],
		suffix: body.slice(prefixEnd + 2),
	};
}

/** Rebuild the main README for a new stable tag, changing only the base record. */
export function composeReadme(prefix, tag, commit, upstreamReadme) {
	const next = prefix.replace(
		BASE_RECORD,
		`<!-- paradev-windows:base ${tag} ${commit} -->`,
	);
	if (next === prefix && !prefix.includes(` ${commit} `)) {
		throw new Error("README prefix has no replaceable base record");
	}
	return `${next}\n\n${upstreamReadme}`;
}

function versionKey(tag) {
	const match = STABLE_TAG.exec(tag ?? "");
	return match ? match.slice(1).map(Number) : null;
}

/**
 * Decide a main sync. Aborts instead of discarding anything unexpected:
 * main may differ from its recorded stable base only in the preserved
 * files, the README must follow the marker contract, and the target
 * must be a newer published stable tag (never a prerelease or a downgrade).
 */
export function planMainSync(state) {
	const abort = (reason) => ({ action: "abort", reason });
	const latestKey = versionKey(state.latestTag);
	if (!latestKey || !/^[0-9a-f]{40}$/.test(state.latestTagCommit ?? "")) {
		return abort("latest stable desktop tag is missing or malformed");
	}
	if (!state.readme) return abort("main README breaks the marker contract");
	if (state.readme.baseTag !== state.baseTag) {
		return abort("README base record disagrees with the merge base tag");
	}
	if (state.readme.baseCommit !== state.baseTagCommit) {
		return abort("README base record commit disagrees with the base tag");
	}
	if (!state.readme.suffixIsBaseReadme) {
		return abort("main README body differs from its recorded upstream base");
	}
	const baseKey = versionKey(state.baseTag);
	if (!baseKey) {
		return abort("main does not descend from a stable desktop tag");
	}
	const extras = (state.mainOnlyPaths ?? []).filter(
		(path) => !PRESERVED_PATHS.includes(path),
	);
	if (extras.length) {
		return abort(
			`main carries changes outside the preserved files: ${extras.join(", ")}`,
		);
	}
	const order = compareKeys(baseKey, latestKey);
	if (order > 0) {
		return abort(
			`main base ${state.baseTag} is newer than latest stable ${state.latestTag}`,
		);
	}
	if (order === 0) return { action: "none", reason: "already synced" };
	return {
		action: "sync",
		from: state.baseTag,
		to: state.latestTag,
		toCommit: state.latestTagCommit,
	};
}

function git(args, options = {}) {
	return execFileSync("git", args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		...options,
	}).trim();
}

function gitBuffer(args) {
	return execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024 });
}

function stateFromGit(latestTag) {
	const upstream =
		process.env.UPSTREAM_GIT_URL || "https://github.com/ParadevAI/Paradev.git";
	git(["fetch", "--no-tags", upstream, `refs/tags/${latestTag}`]);
	const latestTagCommit = git(["rev-parse", "FETCH_HEAD^{commit}"]);
	const mainSha = git(["rev-parse", "HEAD"]);
	const readmeText = gitBuffer(["show", "HEAD:README.md"]).toString("utf8");
	const readme = splitReadme(readmeText);
	if (!readme) {
		return { latestTag, latestTagCommit, mainSha, readme: null };
	}
	git(["fetch", "--no-tags", upstream, `refs/tags/${readme.baseTag}`]);
	const baseTagCommit = git(["rev-parse", "FETCH_HEAD^{commit}"]);
	const mergeBase = git(["merge-base", "HEAD", latestTagCommit]);
	const baseReadme = gitBuffer([`show`, `${baseTagCommit}:README.md`]).toString(
		"utf8",
	);
	const mainOnlyPaths = git([
		"diff",
		"--name-only",
		`${baseTagCommit}..HEAD`,
	])
		.split(/\r?\n/)
		.filter(Boolean);
	return {
		latestTag,
		latestTagCommit,
		mainSha,
		baseTag: mergeBase === baseTagCommit ? readme.baseTag : null,
		baseTagCommit,
		mainOnlyPaths,
		readme: { ...readme, suffixIsBaseReadme: readme.suffix === baseReadme },
	};
}

function applySync(state, plan) {
	const dir = mkdtempSync(join(tmpdir(), "paradev-main-sync-"));
	const index = join(dir, "index");
	const env = { ...process.env, GIT_INDEX_FILE: index };
	try {
		git(["read-tree", state.latestTagCommit], { env });
		const upstreamReadme = gitBuffer([
			"show",
			`${state.latestTagCommit}:README.md`,
		]).toString("utf8");
		const nextReadme = composeReadme(
			state.readme.prefix,
			plan.to,
			plan.toCommit,
			upstreamReadme,
		);
		const readmeFile = join(dir, "README.md");
		writeFileSync(readmeFile, nextReadme);
		const readmeBlob = git(["hash-object", "-w", "--path=README.md", readmeFile]);
		git(["update-index", "--add", "--cacheinfo", `100644,${readmeBlob},README.md`], {
			env,
		});
		for (const path of PRESERVED_PATHS.slice(1)) {
			const entry = git(["ls-tree", "HEAD", "--", path]);
			if (!entry) throw new Error(`preserved file missing on main: ${path}`);
			const [meta] = entry.split("\t");
			const [mode, , sha] = meta.split(" ");
			git(["update-index", "--add", "--cacheinfo", `${mode},${sha},${path}`], {
				env,
			});
		}
		const tree = git(["write-tree"], { env });
		return git([
			"commit-tree",
			tree,
			"-p",
			state.mainSha,
			"-p",
			state.latestTagCommit,
			"-m",
			`chore: sync main to upstream ${plan.to}`,
		]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const [releasesFile, ...rest] = process.argv.slice(2);
	const releases = JSON.parse(readFileSync(releasesFile, "utf8"))
		.flat()
		.filter((release) => !release.draft && release.published_at);
	const version = latestStableVersion(releases);
	if (!version) throw new Error("No published stable desktop release");
	const state = stateFromGit(`desktop-v${version}`);
	const plan = planMainSync(state);
	process.stdout.write(`${JSON.stringify(plan)}\n`);
	if (plan.action === "abort") process.exitCode = 2;
	if (plan.action === "sync" && rest.includes("--apply")) {
		process.stdout.write(`commit=${applySync(state, plan)}\n`);
	}
}
