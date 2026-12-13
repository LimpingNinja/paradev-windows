import { readFileSync } from "node:fs";

const QOL_BRANCH = "Paradev-windows-QoL";
const MARKER_PREFIX = "refs/tags/windows-built/";
const STABLE_TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;

function compareVersions(left, right) {
	return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

const [releasesFile, refsFile] = process.argv.slice(2);
const releases = JSON.parse(readFileSync(releasesFile, "utf8")).flat();
const refs = new Map(
	readFileSync(refsFile, "utf8")
		.trim()
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => {
			const [commit, ref] = line.split("\t");
			return [ref, commit];
		}),
);
const {
	FIRST_VERSION,
	REQUESTED_TAG,
	GITHUB_EVENT_NAME,
	GITHUB_REF_NAME,
	GITHUB_SHA,
} = process.env;
const first = FIRST_VERSION.split(".").map(Number);
const publishedTags = new Set(
	releases
		.filter(
			(release) =>
				!release.draft && !release.prerelease && release.published_at,
		)
		.map((release) => release.tag_name),
);
const tags = [...publishedTags]
	.map((tag) => ({ tag, version: STABLE_TAG.exec(tag)?.slice(1).map(Number) }))
	.filter(
		({ tag, version }) =>
			version &&
			(REQUESTED_TAG
				? tag === REQUESTED_TAG
				: compareVersions(version, first) >= 0),
	)
	.sort((a, b) => compareVersions(a.version, b.version))
	.map(({ tag }) => tag);

if (REQUESTED_TAG && tags.length === 0) {
	throw new Error(
		`No published stable desktop release matches ${REQUESTED_TAG}`,
	);
}

const WINDOWS_BRANCH = "release/windows";
function branchTip(name) {
	const tip =
		GITHUB_REF_NAME === name ? GITHUB_SHA : refs.get(`refs/heads/${name}`);
	if (name === QOL_BRANCH && !tip && GITHUB_REF_NAME !== name) return null;
	if (!/^[0-9a-f]{40}$/.test(tip ?? ""))
		throw new Error(`Missing branch ${name}`);
	return tip;
}
const windowsCommit = branchTip(WINDOWS_BRANCH);
const qolCommit = branchTip(QOL_BRANCH);
const builds = [];
const onPush = GITHUB_EVENT_NAME === "push";
const current = tags.at(-1);
if (!current) throw new Error("No supported upstream desktop release");

for (const tag of tags) {
	if (onPush && tag !== current) continue;
	for (const channel of ["stable", "qol"]) {
		if (channel === "qol" && !qolCommit) continue;
		if (
			onPush &&
			GITHUB_REF_NAME !== (channel === "stable" ? WINDOWS_BRANCH : QOL_BRANCH)
		)
			continue;
		const prefix = `${MARKER_PREFIX + channel}/${tag}/`;
		const marker =
			prefix +
			(channel === "stable" ? windowsCommit : `${windowsCommit}/${qolCommit}`);
		if (!onPush && !REQUESTED_TAG) {
			if (refs.has(marker)) continue;
			if (
				tag !== current &&
				((channel === "stable" && refs.has(MARKER_PREFIX + tag)) ||
					[...refs.keys()].some((ref) => ref.startsWith(prefix)))
			)
				continue;
		}
		builds.push({
			tag,
			windows_commit: windowsCommit,
			qol_commit: channel === "qol" ? qolCommit : "",
			channel,
		});
	}
}
process.stdout.write(`builds=${JSON.stringify(builds)}\n`);
