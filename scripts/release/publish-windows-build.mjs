import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	windowsReleaseNotes,
	windowsReleaseTag,
} from "./windows-release-notes.mjs";

function providerAssets(directory, required) {
	const folder = join(directory, "providers");
	let names;
	try {
		names = readdirSync(folder);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		names = [];
	}
	const packs = names.filter((name) => name.endsWith(".pack.json")).sort();
	const kit = "provider-author-kit.zip";
	if (required && (!packs.length || !names.includes(kit))) {
		throw new Error("Missing required provider packs or author kit");
	}
	if (names.includes(kit)) packs.push(kit);
	return packs.map((name) => join(folder, name));
}

function normalizeNotes(body) {
	return body.replaceAll("\r\n", "\n").trimEnd();
}

export async function publishWindowsBuild(
	directory,
	{ env = process.env, runGh, windowsReleaseNotes },
) {
	const {
		GITHUB_REPOSITORY: repository,
		GITHUB_RUN_ID: runId,
		UPSTREAM_TAG: upstreamTag,
		UPSTREAM_COMMIT: upstreamCommit,
		WINDOWS_COMMIT: windowsCommit,
		QOL_COMMIT: qolCommit,
		WINDOWS_REVISION: revision,
	} = env;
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

	const tag = windowsReleaseTag(version, buildNumber, Boolean(qolCommit));
	const commit = qolCommit || windowsCommit;
	const installer = `Paradev-${version}-x64.exe`;
	const paths = [
		join(directory, "desktop", installer),
		join(directory, "desktop", `${installer}.blockmap`),
		join(directory, "desktop", "latest.yml"),
		join(directory, "bridge", "superset-win32-x64.tar.gz"),
	];
	if (qolCommit) {
		paths.push(
			...providerAssets(directory, env.INCLUDE_PROVIDER_PACKS === "true"),
		);
	}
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
	const notes = await windowsReleaseNotes({
		repository,
		runId,
		upstreamTag,
		upstreamCommit,
		windowsCommit,
		qolCommit,
		tag,
	});
	if (!notes.includes(runUrl) || Buffer.byteLength(notes) > 125_000) {
		throw new Error("Invalid or oversized Windows release notes");
	}
	const channelFlags = qolCommit ? ["--prerelease", "--latest=false"] : [];

	function gh(args, input) {
		if (runGh) return runGh(args, input);
		return execFileSync("gh", [...args, "--repo", repository], {
			input,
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
			normalizeNotes(release.body) !== normalizeNotes(notes)
		) {
			throw new Error(`Existing release ${tag} has different provenance`);
		}
		const expected = new Set(assets.map(({ name }) => name));
		if (release.assets.some(({ name }) => !expected.has(name))) {
			throw new Error(`Unexpected release asset on ${tag}`);
		}
		return assets.filter(({ name, size, digest }) => {
			const uploaded = release.assets.find((asset) => asset.name === name);
			if (
				uploaded &&
				(uploaded.size !== size ||
					(uploaded.digest && uploaded.digest !== digest))
			) {
				throw new Error(
					`Existing release asset differs from the build: ${name}`,
				);
			}
			return !uploaded;
		});
	}

	let release = viewRelease();
	if (!release) {
		gh(
			[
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
				"--notes-file",
				"-",
				...channelFlags,
			],
			notes,
		);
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
	return published.url;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	console.log(
		await publishWindowsBuild(process.argv[2], { windowsReleaseNotes }),
	);
}
