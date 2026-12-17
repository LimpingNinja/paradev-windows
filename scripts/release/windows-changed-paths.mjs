import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
	compareKeys,
	lastShippedBuild,
} from "./windows-release-notes.mjs";

const STABLE_TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;

function publishedReleases(file) {
	return JSON.parse(readFileSync(file, "utf8"))
		.flat()
		.filter((release) => !release.draft && release.published_at);
}

export function latestStableVersion(releases) {
	const latest = releases
		.filter(({ prerelease }) => !prerelease)
		.map(({ tag_name }) => STABLE_TAG.exec(tag_name))
		.filter(Boolean)
		.sort((a, b) =>
			compareKeys(b.slice(1).map(Number), a.slice(1).map(Number)),
		)[0];
	return latest ? latest.slice(1).join(".") : null;
}

function branchTips(refsText) {
	const refs = new Map(
		refsText
			.split(/\r?\n/)
			.filter(Boolean)
			.map((line) => {
				const [commit, ref] = line.split("\t");
				return [ref, commit];
			}),
	);
	return {
		windows: refs.get("refs/heads/release/windows") ?? null,
		qol: refs.get("refs/heads/Paradev-windows-QoL") ?? null,
	};
}

function lastShippedFrom(release) {
	if (!release) return null;
	try {
		return lastShippedBuild(release);
	} catch {
		return null;
	}
}

/**
 * Paths changed per edition since the last build shipped on the latest
 * stable version, per the provenance records in its release notes. A
 * missing release or an unreadable diff yields no paths: the planner
 * treats a missing edition as a new build anyway, and an unreadable
 * diff must never look like a product change.
 */
export function windowsChangedPaths({ releases, published, refsText, diff }) {
	const version = latestStableVersion(releases);
	if (!version) return { stable: [], qol: [] };
	const byTag = new Map(published.map((release) => [release.tag_name, release]));
	const tips = branchTips(refsText);
	const lastStable = lastShippedFrom(byTag.get(`windows-v${version}`));
	const lastQol = lastShippedFrom(byTag.get(`windows-qol-v${version}`));

	const paths = (from, to) => {
		if (!from || !to || from === to) return [];
		try {
			return diff(from, to);
		} catch {
			return [];
		}
	};

	const stable = paths(lastStable?.windows, tips.windows);
	const qol = [
		...new Set([
			...paths(lastQol?.qol, tips.qol),
			...paths(lastQol?.windows, tips.windows),
		]),
	];
	return { stable, qol };
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const [releasesFile, publishedFile, refsFile] = process.argv.slice(2);
	const result = windowsChangedPaths({
		releases: publishedReleases(releasesFile),
		published: publishedReleases(publishedFile),
		refsText: readFileSync(refsFile, "utf8"),
		diff: (from, to) =>
			execFileSync("git", ["diff", "--name-only", `${from}..${to}`], {
				encoding: "utf8",
			})
				.split(/\r?\n/)
				.filter(Boolean),
	});
	process.stdout.write(`${JSON.stringify(result)}\n`);
}
