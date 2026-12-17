import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	createReadStream,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	formatWindowsBuildRecord,
	lastShippedBuild,
	parseWindowsBuildRecords,
	upsertWindowsBuildsSection,
	windowsBuildId,
	windowsReleaseNotes,
} from "./windows-release-notes.mjs";

/** Asset name for an additive build, keeping the real extension last. */
export function additiveAssetName(name, buildId) {
	for (const suffix of [".exe.blockmap", ".exe", ".tar.gz", ".pack.json"]) {
		if (name.endsWith(suffix)) {
			return `${name.slice(0, -suffix.length)}-${buildId}${suffix}`;
		}
	}
	const dot = name.lastIndexOf(".");
	if (dot < 1) throw new Error(`Cannot label release asset ${name}`);
	return `${name.slice(0, dot)}-${buildId}${name.slice(dot)}`;
}

function sameProvenance(left, right) {
	return (
		left.upstream === right.upstream &&
		left.windows === right.windows &&
		(left.qol || null) === (right.qol || null)
	);
}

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

	const [, qolPrefix, version] = parsed;
	if (
		upstreamTag !== `desktop-v${version}` ||
		Boolean(qolPrefix) !== Boolean(qolCommit)
	) {
		throw new Error(
			"Windows release revision disagrees with the upstream tag or build channel",
		);
	}

	const tag = qolCommit ? `windows-qol-v${version}` : `windows-v${version}`;
	const title = `Paradev Windows ${qolCommit ? "QoL " : ""}${version}`;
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

	const provenance = {
		upstream: upstreamCommit,
		windows: windowsCommit,
		qol: qolCommit || null,
	};
	const buildDate = env.BUILD_DATE || new Date().toISOString().slice(0, 10);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(buildDate)) {
		throw new Error("Invalid Windows build date");
	}
	const currentRecord = {
		id: windowsBuildId(provenance),
		date: buildDate,
		...provenance,
	};

	function viewRelease() {
		try {
			return JSON.parse(
				gh([
					"release",
					"view",
					tag,
					"--json",
					"url,name,isDraft,isPrerelease,targetCommitish,body,assets,publishedAt,createdAt",
				]),
			);
		} catch (error) {
			if (/release not found/i.test(String(error.stderr))) return null;
			throw error;
		}
	}

	function legacyBaseline(release) {
		const shipped = lastShippedBuild({ tag_name: tag, body: release.body });
		if (!shipped || shipped.id) return null;
		const date = String(release.publishedAt ?? release.createdAt ?? "").slice(
			0,
			10,
		);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
		return { id: windowsBuildId(shipped), date, ...shipped };
	}

	// Earlier builds keep their own file names, including older provider
	// pack versions. An asset is legitimate when it matches an edition
	// file pattern and any build suffix belongs to a recorded build or
	// to the build this run is about to record (an interrupted upload).
	function isLegitimateAssetName(name, records, pendingId) {
		const patterns = [
			new RegExp(
				`^Paradev-${version.replaceAll(".", "\\.")}-x64(-b-[0-9a-f]{10})?\\.exe(\\.blockmap)?$`,
			),
			/^latest\.yml$/,
			/^superset-win32-x64(-b-[0-9a-f]{10})?\.tar\.gz$/,
			/^[A-Za-z0-9._-]+(-b-[0-9a-f]{10})?\.pack\.json$/,
			/^provider-author-kit(-b-[0-9a-f]{10})?\.zip$/,
		];
		if (!patterns.some((pattern) => pattern.test(name))) return false;
		const suffix = /-(b-[0-9a-f]{10})\./.exec(name)?.[1];
		if (!suffix) return true;
		return suffix === pendingId || records.some((r) => r.id === suffix);
	}

	function additiveAssetsFor(buildId) {
		return assets
			.filter(({ name }) => name !== "latest.yml")
			.map((asset) => ({
				...asset,
				uploadName: additiveAssetName(asset.name, buildId),
			}));
	}

	function missingFrom(release, expected) {
		return expected.filter((asset) => {
			const name = asset.uploadName ?? asset.name;
			const uploaded = release.assets.find((item) => item.name === name);
			if (
				uploaded &&
				(uploaded.size !== asset.size ||
					(uploaded.digest && uploaded.digest !== asset.digest))
			) {
				throw new Error(
					`Existing release asset differs from the build: ${name}`,
				);
			}
			return !uploaded;
		});
	}

	function validateRelease(release, baseline, records, pendingId = null) {
		const expectedTarget = qolCommit ? baseline.qol : baseline.windows;
		if (
			!release ||
			release.name !== title ||
			release.targetCommitish !== expectedTarget ||
			release.isPrerelease !== Boolean(qolCommit)
		) {
			throw new Error(`Existing release ${tag} has different provenance`);
		}
		if (
			release.assets.some(
				({ name }) => !isLegitimateAssetName(name, records, pendingId),
			)
		) {
			throw new Error(`Unexpected release asset on ${tag}`);
		}
	}

	function appendRecords(body, records) {
		const present = new Set(
			parseWindowsBuildRecords(body).map((record) => record.id),
		);
		const missing = records.filter((record) => !present.has(record.id));
		if (!missing.length) return normalizeNotes(body) + "\n";
		return `${normalizeNotes(body)}\n\n${missing.map(formatWindowsBuildRecord).join("\n")}\n`;
	}

	let release = viewRelease();
	if (!release) {
		const body = appendRecords(notes, [currentRecord]);
		if (Buffer.byteLength(body) > 125_000) {
			throw new Error("Invalid or oversized Windows release notes");
		}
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
				title,
				"--notes-file",
				"-",
				...channelFlags,
			],
			body,
		);
		release = viewRelease();
		if (!release) throw new Error(`Unable to verify published release ${tag}`);
	}

	const existingRecords = parseWindowsBuildRecords(release.body);
	const baseline = existingRecords[0] ?? legacyBaseline(release);
	if (!baseline) {
		throw new Error(`Existing release ${tag} has different provenance`);
	}
	const records = existingRecords.length ? existingRecords : [baseline];
	const existing = records.find((record) => sameProvenance(record, provenance));
	const effective = existing ?? currentRecord;
	const isBaselineBuild = sameProvenance(provenance, baseline);
	validateRelease(
		release,
		baseline,
		records,
		isBaselineBuild ? null : effective.id,
	);

	if (isBaselineBuild) {
		const missing = missingFrom(release, assets);
		if (release.isDraft && missing.length > 0) {
			gh(["release", "upload", tag, ...missing.map((asset) => asset.path)]);
			release = viewRelease();
			validateRelease(release, baseline, records);
		}
		if (missingFrom(release, assets).length > 0) {
			throw new Error(`Release ${tag} is missing build assets`);
		}
		if (release.isDraft) {
			gh(["release", "edit", tag, "--draft=false", ...channelFlags]);
		}
		const published = viewRelease();
		if (!published || published.isDraft || missingFrom(published, assets).length > 0) {
			throw new Error(`Unable to verify published release ${tag}`);
		}
		return published.url;
	}

	if (release.isDraft) {
		throw new Error(`Existing release ${tag} has different provenance`);
	}

	// Extending a published release requires its original files. A
	// missing original cannot be restored without replacing assets,
	// so stop instead of publishing over a damaged release.
	const originalNames = [
		`Paradev-${version}-x64.exe`,
		`Paradev-${version}-x64.exe.blockmap`,
		"latest.yml",
		"superset-win32-x64.tar.gz",
	];
	const presentNames = new Set(release.assets.map((asset) => asset.name));
	if (originalNames.some((name) => !presentNames.has(name))) {
		throw new Error(`Release ${tag} is missing original build assets`);
	}

	// Additive build: the original release, tag and assets never change.
	// New files get dated-build names, then notes gain one record and a
	// refreshed builds section. Uploads happen before the notes edit, so
	// notes only ever link files that already exist.
	const additive = additiveAssetsFor(effective.id);
	const missingAdditive = missingFrom(release, additive);
	if (missingAdditive.length > 0) {
		const staging = mkdtempSync(join(tmpdir(), "paradev-windows-build-"));
		try {
			const staged = missingAdditive.map((asset) => {
				const path = join(staging, asset.uploadName);
				copyFileSync(asset.path, path);
				return path;
			});
			gh(["release", "upload", tag, ...staged]);
		} finally {
			rmSync(staging, { recursive: true, force: true });
		}
		release = viewRelease();
		validateRelease(release, baseline, [...records, effective]);
		if (missingFrom(release, additive).length > 0) {
			throw new Error(`Release ${tag} is missing build assets`);
		}
	}

	if (!existing) {
		const nextRecords = [...records, effective];
		let body = upsertWindowsBuildsSection(release.body, nextRecords, {
			repository,
			tag,
			version,
			qol: Boolean(qolCommit),
		});
		body = appendRecords(body, nextRecords);
		if (Buffer.byteLength(body) > 125_000) {
			throw new Error("Invalid or oversized Windows release notes");
		}
		gh(["release", "edit", tag, "--notes-file", "-"], body);
	}

	const published = viewRelease();
	const finalRecords = published ? parseWindowsBuildRecords(published.body) : [];
	if (
		!published ||
		published.isDraft ||
		!finalRecords.some((record) => sameProvenance(record, provenance)) ||
		missingFrom(published, additive).length > 0
	) {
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
