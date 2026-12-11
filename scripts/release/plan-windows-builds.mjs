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
		"No published stable desktop release matches " + REQUESTED_TAG,
	);
}

const windowsCommit =
	GITHUB_REF_NAME === "main" ? GITHUB_SHA : refs.get("refs/heads/main");
const qolCommit =
	GITHUB_REF_NAME === QOL_BRANCH
		? GITHUB_SHA
		: refs.get("refs/heads/" + QOL_BRANCH);
const wasBuilt = (tag) => refs.has(MARKER_PREFIX + tag);
const current = tags.findLast(wasBuilt) ?? tags.at(-1);
const rebuild = Boolean(REQUESTED_TAG) || GITHUB_EVENT_NAME === "push";
const builds = [];

if (GITHUB_REF_NAME !== QOL_BRANCH) {
	const regularTags = tags.filter((tag) =>
		rebuild ? tag === current : !wasBuilt(tag),
	);
	for (const tag of regularTags) {
		builds.push({
			tag,
			windows_commit: windowsCommit,
			qol_commit: "",
			channel: "stable",
		});
	}
}

if (current && qolCommit) {
	const marker =
		MARKER_PREFIX + ["qol", current, windowsCommit, qolCommit].join("/");
	if (rebuild || !refs.has(marker)) {
		builds.push({
			tag: current,
			windows_commit: windowsCommit,
			qol_commit: qolCommit,
			channel: "qol",
		});
	}
}

if (builds.length > 0 && !windowsCommit) {
	throw new Error("Unable to determine the Windows main commit");
}
process.stdout.write("builds=" + JSON.stringify(builds) + "\n");
