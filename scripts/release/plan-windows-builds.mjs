import { readFileSync } from "node:fs";
import {
	compareKeys,
	lastShippedBuild,
	parseReleaseTag,
} from "./windows-release-notes.mjs";

const QOL_BRANCH = "Paradev-windows-QoL";
const STABLE_TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;

const [releasesFile, refsFile, localFile, changesFile, validatedFile] =
	process.argv.slice(2);
const {
	REQUESTED_TAG,
	GITHUB_EVENT_NAME,
	GITHUB_REF_NAME,
	GITHUB_REF_TYPE,
} = process.env;

/** Paths that never change the shipped installers or provider packs. */
export function isProductPath(path) {
	if (/\.(test|stories)\.[tj]sx?$/.test(path)) return false;
	// Plugin and provider skills ship as markdown, so they are product.
	if (path.startsWith("plugins/") || path.startsWith("providers/")) return true;
	if (path.startsWith(".github/")) return false;
	if (path.startsWith("scripts/release/")) return false;
	if (path.startsWith("docs/")) return false;
	if (path.startsWith("plans/")) return false;
	if (path === "QoL-Features" || path.startsWith("QoL-Features/")) return false;
	if (path === "QoL-History.md") return false;
	if (path.endsWith(".md")) return false;
	return true;
}

/** Latest successful Validate composition head per integration branch. */
function validatedTips() {
	if (!validatedFile) return {};
	const parsed = JSON.parse(readFileSync(validatedFile, "utf8"));
	const tip = (value) =>
		typeof value === "string" && /^[0-9a-f]{40}$/.test(value) ? value : null;
	return {
		windows: tip(parsed["release/windows"]),
		qol: tip(parsed[QOL_BRANCH]),
	};
}

function changedPaths() {
	if (!changesFile) return { stable: [], qol: [] };
	const parsed = JSON.parse(readFileSync(changesFile, "utf8"));
	const list = (value) =>
		Array.isArray(value) ? value.filter((p) => typeof p === "string") : [];
	return {
		stable: list(parsed.stable).filter(isProductPath),
		qol: list(parsed.qol).filter(isProductPath),
	};
}

function publishedReleases(file) {
	return JSON.parse(readFileSync(file, "utf8"))
		.flat()
		.filter((release) => !release.draft && release.published_at);
}

const latest = publishedReleases(releasesFile)
	.filter(({ prerelease }) => !prerelease)
	.map(({ tag_name }) => STABLE_TAG.exec(tag_name))
	.filter(Boolean)
	.sort((a, b) =>
		compareKeys(b.slice(1).map(Number), a.slice(1).map(Number)),
	)[0];
if (!latest) throw new Error("No published stable desktop release");
const tag = latest[0];
const version = latest.slice(1).join(".");

function branchTips() {
	const refs = new Map(
		readFileSync(refsFile, "utf8")
			.split(/\r?\n/)
			.map((line) => {
				const [commit, ref] = line.split("\t");
				return [ref, commit];
			}),
	);
	function branchTip(name) {
		const tip = refs.get(`refs/heads/${name}`);
		if (!/^[0-9a-f]{40}$/.test(tip ?? "")) {
			throw new Error(`Missing branch ${name}`);
		}
		return tip;
	}
	return {
		windowsCommit: branchTip("release/windows"),
		qolCommit: branchTip(QOL_BRANCH),
	};
}

function plan() {
	const empty = { builds: [], changed: { stable: false, qol: false } };
	if (
		GITHUB_REF_NAME !== "main" ||
		(GITHUB_REF_TYPE && GITHUB_REF_TYPE !== "branch")
	) {
		return empty;
	}

	if (
		GITHUB_EVENT_NAME !== "workflow_run" &&
		!["schedule", "workflow_dispatch"].includes(GITHUB_EVENT_NAME)
	) {
		return empty;
	}
	if (REQUESTED_TAG && REQUESTED_TAG !== tag) {
		throw new Error(`Requested tag must be the latest stable release ${tag}`);
	}

	const { windowsCommit, qolCommit } = branchTips();

	// An edition publishes only from tips whose latest Validate
	// composition push run succeeded at the exact commit. No event,
	// including a manual dispatch, approves a failed or stale validation.
	const validated = validatedTips();
	const validatedFor = {
		stable: validated.windows === windowsCommit,
		qol: validated.qol === qolCommit && validated.windows === windowsCommit,
	};

	const published = new Map(
		publishedReleases(localFile).map((release) => [
			release.tag_name,
			release,
		]),
	);

	// The last build actually shipped on each edition, from its own
	// release notes. Malformed provenance yields no build, never a guess.
	function lastShipped(releaseTag) {
		const release = published.get(releaseTag);
		if (!release) return null;
		try {
			return lastShippedBuild(release);
		} catch {
			return null;
		}
	}
	for (const name of published.keys()) {
		const edition = parseReleaseTag(name);
		if (
			edition &&
			compareKeys(edition.key.slice(0, 3), latest.slice(1).map(Number)) > 0
		) {
			return empty;
		}
	}

	const paths = changedPaths();
	const lastStable = lastShipped(`windows-v${version}`);
	const lastQol = lastShipped(`windows-qol-v${version}`);
	const changed = {
		stable:
			Boolean(lastStable) &&
			lastStable.windows !== windowsCommit &&
			paths.stable.length > 0,
		qol:
			Boolean(lastQol) &&
			(lastQol.qol !== qolCommit || lastQol.windows !== windowsCommit) &&
			paths.qol.length > 0,
	};

	const builds = [];
	for (const channel of ["stable", "qol"]) {
		if (!validatedFor[channel]) continue;
		const releaseTag =
			channel === "stable"
				? `windows-v${version}`
				: `windows-qol-v${version}`;
		const isNew = !published.has(releaseTag);
		const isChanged = !isNew && changed[channel];
		if (!isNew && !isChanged) continue;
		builds.push({
			tag,
			windows_commit: windowsCommit,
			qol_commit: channel === "qol" ? qolCommit : "",
			channel,
			mode: isNew ? "new" : "changed",
		});
	}
	return { builds, changed };
}

const planned = plan();
process.stdout.write(
	`builds=${JSON.stringify(planned.builds)}\nversion=${version}\nchanged=${JSON.stringify(planned.changed)}\n`,
);
