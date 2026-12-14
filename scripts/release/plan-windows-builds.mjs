import { readFileSync } from "node:fs";
import { compareKeys, parseReleaseTag } from "./windows-release-notes.mjs";

const QOL_BRANCH = "Paradev-windows-QoL";
const STABLE_TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;

const [releasesFile, refsFile, localFile] = process.argv.slice(2);
const { REQUESTED_TAG, GITHUB_EVENT_NAME, GITHUB_REF_NAME, GITHUB_REF_TYPE } =
	process.env;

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

function plan() {
	if (
		GITHUB_REF_NAME !== "main" ||
		(GITHUB_REF_TYPE && GITHUB_REF_TYPE !== "branch") ||
		!["schedule", "workflow_dispatch"].includes(GITHUB_EVENT_NAME)
	) {
		return [];
	}
	if (REQUESTED_TAG && REQUESTED_TAG !== tag) {
		throw new Error(`Requested tag must be the latest stable release ${tag}`);
	}

	const published = new Set(
		publishedReleases(localFile).map(({ tag_name }) => tag_name),
	);
	for (const name of published) {
		const edition = parseReleaseTag(name);
		if (
			edition &&
			compareKeys(edition.key.slice(0, 3), latest.slice(1).map(Number)) > 0
		) {
			return [];
		}
	}

	const channels = [];
	if (!published.has(`windows-v${version}`)) channels.push("stable");
	if (!published.has(`windows-qol-v${version}`)) channels.push("qol");
	if (!channels.length) return [];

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
	const windowsCommit = branchTip("release/windows");
	const qolCommit = branchTip(QOL_BRANCH);
	return channels.map((channel) => ({
		tag,
		windows_commit: windowsCommit,
		qol_commit: channel === "qol" ? qolCommit : "",
		channel,
	}));
}

process.stdout.write(`builds=${JSON.stringify(plan())}\nversion=${version}\n`);
