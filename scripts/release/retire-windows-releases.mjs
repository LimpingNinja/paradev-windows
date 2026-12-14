import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { compareKeys, parseReleaseTag } from "./windows-release-notes.mjs";

const repository = "LimpingNinja/paradev-windows";

function edition(release) {
	const parsed = parseReleaseTag(release.tag_name);
	if (
		!parsed ||
		release.draft ||
		!release.published_at ||
		parsed.qol !== release.prerelease
	)
		return null;
	const { qol, version } = parsed;
	if (
		release.tag_name !== `windows-${qol ? "qol-" : ""}v${version}` ||
		release.name !== `Paradev Windows ${qol ? "QoL " : ""}${version}`
	)
		return null;
	return parsed;
}

function verifyEdition(release, version, qol) {
	const parsed = release && edition(release);
	if (!parsed || parsed.version !== version || parsed.qol !== qol)
		throw new Error("Missing published Windows release pair");
	const assets = new Set(
		release.assets
			.filter((asset) => asset.state === "uploaded" && asset.size > 0)
			.map((asset) => asset.name),
	);
	const installer = `Paradev-${version}-x64.exe`;
	const required = [
		installer,
		`${installer}.blockmap`,
		"latest.yml",
		"superset-win32-x64.tar.gz",
	];
	if (qol) required.push("provider-author-kit.zip");
	if (
		!required.every((name) => assets.has(name)) ||
		(qol && ![...assets].some((name) => name.endsWith(".pack.json")))
	)
		throw new Error(`Incomplete assets for ${release.tag_name}`);
}

export function retireWindowsReleases(version, gh) {
	const stable = parseReleaseTag(`windows-v${version}`);
	if (!stable || stable.version !== version || stable.qol)
		throw new Error("Invalid Windows version");
	const root = `repos/${repository}/releases`;
	const published = JSON.parse(
		gh(["api", `${root}?per_page=100`, "--paginate", "--slurp"]),
	).flat();
	const older = published.filter((release) => {
		const parsed = edition(release);
		return parsed && compareKeys(parsed.key, stable.key) < 0;
	});
	if (!older.length) return;
	for (const qol of [false, true]) {
		const tag = `windows-${qol ? "qol-" : ""}v${version}`;
		verifyEdition(
			published.find((r) => r.tag_name === tag),
			version,
			qol,
		);
	}
	const latest = JSON.parse(gh(["api", `${root}/latest`]));
	if (latest.tag_name !== `windows-v${version}`)
		throw new Error("Replacement is not the latest Windows release");
	for (const release of older) {
		const ref = JSON.parse(
			gh(["api", `repos/${repository}/git/ref/tags/${release.tag_name}`]),
		);
		if (
			ref.object.type !== "commit" ||
			ref.object.sha !== release.target_commitish
		)
			throw new Error(`Unexpected tag target for ${release.tag_name}`);
	}
	for (const release of older) {
		gh([
			"release",
			"delete",
			release.tag_name,
			"--repo",
			repository,
			"--yes",
			"--cleanup-tag",
		]);
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	if (
		process.env.GITHUB_REPOSITORY !== repository ||
		process.env.GITHUB_REF !== "refs/heads/main" ||
		!["schedule", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME)
	)
		throw new Error("Invalid Windows release context");
	retireWindowsReleases(process.argv[2], (args) =>
		execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }),
	);
}
