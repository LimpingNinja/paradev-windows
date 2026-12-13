import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { basename, join } from "node:path";

const {
	GITHUB_REPOSITORY: repository,
	GITHUB_RUN_ID: runId,
	UPSTREAM_TAG: upstreamTag,
	UPSTREAM_COMMIT: upstreamCommit,
	WINDOWS_COMMIT: windowsCommit,
	QOL_COMMIT: qolCommit,
	WINDOWS_REVISION: revision,
} = process.env;
const [directory] = process.argv.slice(2);
const parsed = /^(qol-)?(\d+\.\d+\.\d+)-(r\d+\.\d+)$/.exec(revision ?? "");
const isCommit = (value) => /^[a-f0-9]{40}$/.test(value ?? "");
if (
	repository !== "LimpingNinja/paradev-windows" ||
	!directory ||
	!parsed ||
	!isCommit(upstreamCommit) ||
	!isCommit(windowsCommit) ||
	(qolCommit && !isCommit(qolCommit)) ||
	!/^\d+$/.test(runId ?? "")
) {
	throw new Error("Invalid Windows release provenance");
}

const [, qolPrefix, version, buildNumber] = parsed;
if (
	upstreamTag !== `desktop-v${version}` ||
	Boolean(qolPrefix) !== Boolean(qolCommit)
) {
	throw new Error(
		"Windows release revision disagrees with the upstream tag or build channel",
	);
}

const tag = `windows-${qolPrefix ?? ""}v${version}-${buildNumber}`;
const commit = qolCommit || windowsCommit;
const installer = `Paradev-${version}-x64.exe`;
const paths = [
	join(directory, "desktop", installer),
	join(directory, "desktop", `${installer}.blockmap`),
	join(directory, "desktop", "latest.yml"),
	join(directory, "bridge", "superset-win32-x64.tar.gz"),
];
const assets = await Promise.all(
	paths.map(async (path) => {
		const file = statSync(path);
		if (!file.isFile() || file.size === 0) {
			throw new Error(`Missing or empty release asset ${path}`);
		}
		const hash = createHash("sha256");
		for await (const chunk of createReadStream(path)) hash.update(chunk);
		return {
			name: basename(path),
			size: file.size,
			digest: `sha256:${hash.digest("hex")}`,
			path,
		};
	}),
);

const runUrl = `https://github.com/${repository}/actions/runs/${runId}`;
const source = `https://github.com/${repository}`;
const notes = [
	...(qolCommit
		? [
				"## Windows QoL",
				"",
				"Includes the Windows port plus [Muse Code native chat](" +
					source +
					"/tree/" +
					qolCommit +
					"/QoL-Features/MuseCode) and [Devin Code native chat](" +
					source +
					"/tree/" +
					qolCommit +
					"/QoL-Features/DevinCode).",
				"",
				"Choose models and reasoning levels, use Devin Fusion pairs, review approvals, and track quota in the sidebar. Both chat providers support enabled Paradev plugin tools.",
				"",
				"[Feature history and installation guides](" +
					source +
					"/blob/" +
					qolCommit +
					"/QoL-History.md)",
				"",
			]
		: [
				"## Windows",
				"",
				"The Windows port of the upstream desktop release, without the optional QoL chat integrations.",
				"",
			]),
	"Windows x64 desktop installer and standalone bridge. The installer is unsigned.",
	"",
	`- Upstream ${upstreamTag} (\`${upstreamCommit}\`)`,
	`- Windows integration \`${windowsCommit}\``,
	...(qolCommit ? [`- QoL \`${qolCommit}\``] : []),
	`- [Build and verification](${runUrl})`,
].join("\n");
const channelFlags = qolCommit ? ["--prerelease", "--latest=false"] : [];

function gh(args) {
	return execFileSync("gh", [...args, "--repo", repository], {
		encoding: "utf8",
		windowsHide: true,
		env: { ...process.env, GH_PROMPT_DISABLED: "1" },
	}).trim();
}

function viewRelease() {
	try {
		return JSON.parse(
			gh([
				"release",
				"view",
				tag,
				"--json",
				"url,isDraft,isPrerelease,targetCommitish,body,assets",
			]),
		);
	} catch (error) {
		if (/release not found/i.test(String(error.stderr))) return null;
		throw error;
	}
}

function missingAssets(release) {
	if (
		!release ||
		release.targetCommitish !== commit ||
		release.isPrerelease !== Boolean(qolCommit) ||
		!release.body.includes(runUrl)
	) {
		throw new Error(`Existing release ${tag} has different provenance`);
	}
	return assets.filter(({ name, size, digest }) => {
		const uploaded = release.assets.find((asset) => asset.name === name);
		if (
			uploaded &&
			(uploaded.size !== size ||
				(uploaded.digest && uploaded.digest !== digest))
		) {
			throw new Error(`Existing release asset differs from the build: ${name}`);
		}
		return !uploaded;
	});
}

let release = viewRelease();
if (!release) {
	gh([
		"release",
		"create",
		tag,
		...paths,
		"--draft",
		"--target",
		commit,
		"--title",
		"Paradev Windows " +
			(qolCommit ? "QoL " : "") +
			version +
			" (" +
			buildNumber +
			")",
		"--notes",
		notes,
		...channelFlags,
	]);
	release = viewRelease();
}
const missing = missingAssets(release);
if (release.isDraft && missing.length > 0) {
	gh(["release", "upload", tag, ...missing.map((asset) => asset.path)]);
	release = viewRelease();
}
if (missingAssets(release).length > 0) {
	throw new Error(`Release ${tag} is missing build assets`);
}
if (release.isDraft) {
	gh(["release", "edit", tag, "--draft=false", ...channelFlags]);
}
const published = viewRelease();
if (!published || published.isDraft || missingAssets(published).length > 0) {
	throw new Error(`Unable to verify published release ${tag}`);
}
console.log(published.url);
