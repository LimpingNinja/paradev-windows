import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

const UPSTREAM_REPOSITORY = "ParadevAI/Paradev";
const MAX_COMMITS_PER_SECTION = 100;
const MAX_PATCH_LINES = 200;
const MAX_SUBJECT_LENGTH = 140;
const TYPE_ORDER = [
	"feat",
	"fix",
	"perf",
	"refactor",
	"docs",
	"test",
	"ci",
	"build",
	"style",
	"chore",
	"revert",
	"other",
];
const KNOWN_TYPES = new Set(TYPE_ORDER);
const SHA = /^[a-f0-9]{40}$/;
const UPSTREAM_TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;
const RELEASE_TAG = /^windows-(?<qol>qol-)?v(?<version>\d+\.\d+\.\d+)$/;
const LEGACY_TAGS = [
	/^windows-(?<qol>qol-)?v(?<version>\d+\.\d+\.\d+)-r(?<run>\d+)\.(?<attempt>\d+)$/,
	/^windows-v(?<version>\d+\.\d+\.\d+)-rev(?<run>\d+)\.(?<attempt>\d+)(?<qol>-qol)?$/,
];

const execFileAsync = promisify(execFile);

async function defaultExec(file, args) {
	const { stdout } = await execFileAsync(file, args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		windowsHide: true,
		env: { ...process.env, GH_PROMPT_DISABLED: "1" },
	});
	return stdout;
}

export function parseReleaseTag(value) {
	const match =
		RELEASE_TAG.exec(value ?? "") ??
		LEGACY_TAGS.map((pattern) => pattern.exec(value ?? "")).find(Boolean);
	if (!match) return null;
	const { version, run, attempt, qol } = match.groups;
	return {
		qol: Boolean(qol),
		version,
		key: [...version.split("."), run ?? 0, attempt ?? 0].map(Number),
	};
}

const BUILD_RECORD =
	/^<!-- paradev-windows:build id=(\S+) date=(\d{4}-\d{2}-\d{2}) upstream=([0-9a-f]{40}) windows=([0-9a-f]{40}) qol=([0-9a-f]{40}|-) -->$/gm;
export const BUILDS_SECTION_START = "<!-- paradev-windows:builds -->";
export const BUILDS_SECTION_END = "<!-- /paradev-windows:builds -->";

/** Stable build identifier for one shipped source provenance. */
export function windowsBuildId({ upstream, windows, qol }) {
	const digest = createHash("sha256")
		.update(`${upstream}|${windows}|${qol || "-"}`)
		.digest("hex");
	return `b-${digest.slice(0, 10)}`;
}

export function formatWindowsBuildRecord(record) {
	return `<!-- paradev-windows:build id=${record.id} date=${record.date} upstream=${record.upstream} windows=${record.windows} qol=${record.qol || "-"} -->`;
}

/** Build records embedded in a release body, oldest first. */
export function parseWindowsBuildRecords(body) {
	const records = [];
	for (const match of String(body ?? "").matchAll(BUILD_RECORD)) {
		records.push({
			id: match[1],
			date: match[2],
			upstream: match[3],
			windows: match[4],
			qol: match[5] === "-" ? null : match[5],
		});
	}
	const seen = new Set();
	for (const record of records) {
		if (seen.has(record.id) || record.id !== windowsBuildId(record)) {
			throw new Error(`Invalid Windows build record ${record.id}`);
		}
		seen.add(record.id);
	}
	return records;
}

/**
 * Provenance of the last build shipped on one edition release. Prefers
 * embedded build records and falls back to the Build details lines that
 * every published edition carries. Returns null when neither parses, so
 * malformed provenance fails closed instead of republishing.
 */
export function lastShippedBuild(release) {
	if (!release) return null;
	const records = parseWindowsBuildRecords(release.body);
	const last = records.at(-1);
	if (last) return last;
	const body = String(release.body ?? "").replaceAll("\r\n", "\n");
	const upstream = /- Upstream \S+ \(`([0-9a-f]{40})`\)/.exec(body)?.[1];
	const windows = /- Windows integration `([0-9a-f]{40})`/.exec(body)?.[1];
	const qolLine = /- QoL `([0-9a-f]{40})`/.exec(body)?.[1] ?? null;
	const isQol = String(release.tag_name ?? "").startsWith("windows-qol-");
	if (!upstream || !windows || (isQol && !qolLine)) return null;
	return { upstream, windows, qol: isQol ? qolLine : null };
}

function buildDownloadNames(version, qol, id) {
	return {
		installer: `Paradev-${version}-x64-${id}.exe`,
		bridge: `superset-win32-x64-${id}.tar.gz`,
	};
}

/**
 * Insert or refresh the visible updated-builds section. Everything
 * outside the marked section stays byte-identical to the input body.
 */
export function upsertWindowsBuildsSection(
	body,
	records,
	{ repository, tag, version, qol },
) {
	const lines = [BUILDS_SECTION_START, "## Updated builds", ""];
	lines.push(
		"The newest build is linked first. Original release files stay unchanged and downloadable. All files of one build share its build id in their file names, including provider packs. Install an updated build manually. The built-in updater keeps offering the original build.",
		"",
	);
	for (const record of records.slice(1).reverse()) {
		const names = buildDownloadNames(version, qol, record.id);
		const base = `https://github.com/${repository}/releases/download/${tag}`;
		const sources = [
			`Windows \`${record.windows.slice(0, 7)}\``,
			...(record.qol ? [`QoL \`${record.qol.slice(0, 7)}\``] : []),
		].join(", ");
		lines.push(
			`- ${record.date} · build \`${record.id}\`: [Installer](${base}/${names.installer}) · [Bridge](${base}/${names.bridge}) — ${sources}`,
		);
	}
	lines.push("", BUILDS_SECTION_END);
	const section = lines.join("\n");

	const normalized = String(body ?? "").replaceAll("\r\n", "\n");
	const start = normalized.indexOf(BUILDS_SECTION_START);
	const end = normalized.indexOf(BUILDS_SECTION_END);
	if (start >= 0 && end > start) {
		return `${normalized.slice(0, start)}${section}${normalized.slice(end + BUILDS_SECTION_END.length)}`;
	}
	if (start >= 0 || end >= 0) {
		throw new Error("Windows builds section markers are unbalanced");
	}
	const changesAt = normalized.indexOf("\n## Changes");
	if (changesAt >= 0) {
		return `${normalized.slice(0, changesAt + 1)}${section}\n\n${normalized.slice(changesAt + 1)}`;
	}
	return `${normalized.trimEnd()}\n\n${section}\n`;
}

export function compareKeys(left, right) {
	for (let index = 0; index < left.length; index += 1) {
		if (left[index] !== right[index]) return left[index] - right[index];
	}
	return 0;
}

function escapeMarkdown(value) {
	return String(value)
		.replace(/\p{Cc}/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\\/g, "\\\\")
		.replace(/([`*_{}[\]()#<>|])/g, "\\$1");
}

function parseProvenance(body, { qol, version }) {
	if (typeof body !== "string") return null;
	const bodyLines = body.split(/\r?\n/);
	const headingAt = bodyLines.findLastIndex(
		(line) => line.trim() === "## Build details",
	);
	let section = body;
	if (headingAt !== -1) {
		const rest = bodyLines.slice(headingAt + 1);
		const nextHeading = rest.findIndex((line) => line.startsWith("## "));
		section = (nextHeading === -1 ? rest : rest.slice(0, nextHeading)).join(
			"\n",
		);
	}
	const upstream =
		/^- Upstream (desktop-v\d+\.\d+\.\d+) \(`([a-f0-9]{40})`\)\s*$/m.exec(
			section,
		);
	const windows = /^- Windows (?:integration|main) `([a-f0-9]{40})`\s*$/m.exec(
		section,
	);
	const qolLine = /^- QoL `([a-f0-9]{40})`\s*$/m.exec(section);
	if (!upstream || !windows) return null;
	if (upstream[1] !== `desktop-v${version}`) return null;
	if (qol !== Boolean(qolLine)) return null;
	return {
		upstreamTag: upstream[1],
		upstreamCommit: upstream[2],
		windowsCommit: windows[1],
		qolCommit: qolLine?.[1] ?? null,
	};
}

function parseSubject(subject) {
	const match = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s+(.+)$/.exec(subject);
	if (match && KNOWN_TYPES.has(match[1])) {
		return { type: match[1], scope: match[2] ?? "", text: match[4] };
	}
	return { type: "other", scope: "", text: subject };
}

function renderCommits(commits, repository) {
	const groups = new Map();
	for (const commit of commits) {
		const parsed = parseSubject(commit.subject);
		if (!groups.has(parsed.type)) groups.set(parsed.type, []);
		const text =
			parsed.text.length > MAX_SUBJECT_LENGTH
				? `${parsed.text.slice(0, MAX_SUBJECT_LENGTH - 1)}…`
				: parsed.text;
		const scope = parsed.scope ? `${escapeMarkdown(parsed.scope)}: ` : "";
		groups
			.get(parsed.type)
			.push(
				`- ${scope}${escapeMarkdown(text)} [\`${commit.sha.slice(0, 7)}\`](https://github.com/${repository}/commit/${commit.sha})`,
			);
	}
	const lines = [];
	for (const type of TYPE_ORDER) {
		const entries = groups.get(type);
		if (!entries?.length) continue;
		lines.push(`#### (${type})`, "", ...entries, "");
	}
	return lines;
}

function resolvePatchLink(target, source, qolSha) {
	if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(target)) return target;
	if (/^(?:mailto:|#)/.test(target)) return target;
	const suffixAt = target.search(/[?#]/);
	const path = suffixAt === -1 ? target : target.slice(0, suffixAt);
	const suffix = suffixAt === -1 ? "" : target.slice(suffixAt);
	if (!path) return target;
	const segments = path.startsWith("/") ? [] : ["QoL-Features"];
	for (const segment of path.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (segments.length === 0) {
				throw new Error(
					`QoL-Features/patches.md link escapes the repository: ${target}`,
				);
			}
			segments.pop();
		} else {
			segments.push(segment);
		}
	}
	if (segments.length === 0) return `${source}/tree/${qolSha}${suffix}`;
	const last = segments.at(-1);
	const kind = /\.[a-z0-9]+$/i.test(last) ? "blob" : "tree";
	const encoded = segments.map((segment) => encodeURIComponent(segment));
	return `${source}/${kind}/${qolSha}/${encoded.join("/")}${suffix}`;
}

function renderPatchLine(line, source, qolSha) {
	return line
		.replaceAll("{source}", `${source}/tree/${qolSha}`)
		.replace(
			/\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g,
			(_match, text, target) =>
				`[${text}](${resolvePatchLink(target, source, qolSha)})`,
		);
}

function parsePatchInventory(patches, source, qolSha) {
	const lines = [];
	for (const raw of patches.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		if (line.startsWith("- ")) lines.push(line);
		else if (line.startsWith("* ")) lines.push(`- ${line.slice(2)}`);
		else {
			throw new Error(
				`QoL-Features/patches.md at ${qolSha} has a non-bullet line: ${line.slice(0, 80)}`,
			);
		}
	}
	if (lines.length === 0) {
		throw new Error(`QoL-Features/patches.md at ${qolSha} lists no patches`);
	}
	if (lines.length > MAX_PATCH_LINES) {
		throw new Error(
			`QoL-Features/patches.md at ${qolSha} lists ${lines.length} patches, over the ${MAX_PATCH_LINES} line limit`,
		);
	}
	return lines.map((line) => renderPatchLine(line, source, qolSha));
}

export async function windowsReleaseNotes(
	{
		repository,
		runId,
		upstreamTag,
		upstreamCommit,
		windowsCommit,
		qolCommit,
		tag,
	},
	{ exec = defaultExec, env = process.env } = {},
) {
	const qolSha = qolCommit || null;
	const current = parseReleaseTag(tag);
	if (
		!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") ||
		!/^\d+$/.test(String(runId ?? "")) ||
		!UPSTREAM_TAG.test(upstreamTag ?? "") ||
		!SHA.test(upstreamCommit ?? "") ||
		!SHA.test(windowsCommit ?? "") ||
		(qolSha && !SHA.test(qolSha)) ||
		!current ||
		current.qol !== Boolean(qolSha) ||
		upstreamTag !== `desktop-v${current.version}`
	) {
		throw new Error("Invalid Windows release provenance for release notes");
	}
	const isQol = current.qol;
	const source = `https://github.com/${repository}`;
	const runUrl = `${source}/actions/runs/${runId}`;

	const git = (args) => exec("git", args);
	const ghJson = async (args) =>
		JSON.parse(await exec("gh", [...args, "--repo", repository]));
	const commitExists = async (sha) => {
		try {
			await git(["cat-file", "-e", `${sha}^{commit}`]);
			return true;
		} catch {
			return false;
		}
	};
	const isAncestor = async (ancestor, descendant) => {
		if (ancestor === descendant) return true;
		try {
			await git(["merge-base", "--is-ancestor", ancestor, descendant]);
			return true;
		} catch {
			return false;
		}
	};

	for (const sha of [windowsCommit, qolSha].filter(Boolean)) {
		if (!(await commitExists(sha))) {
			throw new Error(`Release commit ${sha} is not in this checkout`);
		}
	}
	const upstreamPresent = await commitExists(upstreamCommit);

	let previous = null;
	const listed = await ghJson([
		"release",
		"list",
		"--limit",
		"100",
		"--json",
		"tagName,isDraft,publishedAt",
	]);
	if (!Array.isArray(listed)) {
		throw new Error("Unexpected gh release list response");
	}
	const candidates = listed
		.map((release) => ({ release, parsed: parseReleaseTag(release.tagName) }))
		.filter(
			({ release, parsed }) =>
				parsed &&
				parsed.qol === isQol &&
				!release.isDraft &&
				Boolean(release.publishedAt) &&
				release.tagName !== tag &&
				compareKeys(parsed.key.slice(0, 3), current.key.slice(0, 3)) < 0,
		)
		.sort((a, b) => compareKeys(b.parsed.key, a.parsed.key));
	for (const { release, parsed } of candidates) {
		const viewed = await ghJson([
			"release",
			"view",
			release.tagName,
			"--json",
			"body,isDraft,publishedAt",
		]);
		if (viewed.isDraft || !viewed.publishedAt) continue;
		const provenance = parseProvenance(viewed.body, parsed);
		if (!provenance) continue;
		if (!(await commitExists(provenance.windowsCommit))) continue;
		if (provenance.qolCommit && !(await commitExists(provenance.qolCommit))) {
			continue;
		}
		if (!(await isAncestor(provenance.windowsCommit, windowsCommit))) continue;
		if (isQol && !(await isAncestor(provenance.qolCommit, qolSha))) {
			continue;
		}
		previous = { tag: release.tagName, ...provenance };
		break;
	}

	const seen = new Set();
	async function changes(from, to, exclusions) {
		if (!from || from === to) return { commits: [], total: 0, from, to };
		const range = [`${from}..${to}`, ...exclusions.map((sha) => `^${sha}`)];
		const total = Number(
			(await git(["rev-list", "--count", "--no-merges", ...range])).trim(),
		);
		if (!Number.isInteger(total) || total < 0) {
			throw new Error(`Unexpected git rev-list count for ${from}..${to}`);
		}
		const output = await git([
			"log",
			"--no-merges",
			`--max-count=${MAX_COMMITS_PER_SECTION + 1}`,
			"--format=%H%x1f%s%x1e",
			...range,
		]);
		const commits = [];
		for (const record of output.split("\u001e")) {
			const [sha, subject] = record.trim().split("\u001f");
			if (!SHA.test(sha ?? "") || !subject) continue;
			if (/^Merge (branch|pull request|remote-tracking)/.test(subject)) {
				continue;
			}
			const dedupKey = subject.trim().toLowerCase();
			if (seen.has(sha) || seen.has(dedupKey)) continue;
			seen.add(sha);
			seen.add(dedupKey);
			commits.push({ sha, subject: subject.trim() });
			if (commits.length >= MAX_COMMITS_PER_SECTION) break;
		}
		return { commits, total: Math.max(total, commits.length), from, to };
	}

	function renderSection(title, result, sectionRepository = repository) {
		const lines = [`### ${title}`, ""];
		if (result.commits.length === 0) {
			lines.push("No source changes in this release.", "");
			return lines;
		}
		lines.push(...renderCommits(result.commits, sectionRepository));
		if (result.total > result.commits.length) {
			lines.push(
				`- …and ${result.total - result.commits.length} more: [full comparison](https://github.com/${sectionRepository}/compare/${result.from}...${result.to})`,
				"",
			);
		}
		return lines;
	}

	let patchLines = null;
	const providerPacksEnabled = env.INCLUDE_PROVIDER_PACKS === "true";
	if (isQol) {
		let patches = null;
		try {
			patches = await git(["show", `${qolSha}:QoL-Features/patches.md`]);
		} catch {
			patches = null;
		}
		if (patches !== null) {
			patchLines = parsePatchInventory(patches, source, qolSha);
		} else {
			let platform = providerPacksEnabled;
			if (!platform) {
				try {
					await git(["cat-file", "-e", `${qolSha}:providers/build.ts`]);
					platform = true;
				} catch {
					platform = false;
				}
			}
			if (platform) {
				throw new Error(
					`QoL-Features/patches.md is missing at QoL commit ${qolSha}`,
				);
			}
		}
	}

	const windowsChanges = previous
		? await changes(previous.windowsCommit, windowsCommit, [
				...(upstreamPresent ? [upstreamCommit] : []),
			])
		: null;
	const qolChanges =
		isQol && previous
			? await changes(previous.qolCommit, qolSha, [
					windowsCommit,
					...(upstreamPresent ? [upstreamCommit] : []),
				])
			: null;
	const upstreamChanges =
		previous &&
		previous.upstreamTag !== upstreamTag &&
		upstreamPresent &&
		(await commitExists(previous.upstreamCommit)) &&
		(await isAncestor(previous.upstreamCommit, upstreamCommit))
			? await changes(previous.upstreamCommit, upstreamCommit, [])
			: null;

	const lines = [
		isQol ? "## Windows QoL" : "## Windows",
		"",
		isQol
			? `> **NOTICE** — This is the QoL version. It includes the additional feature patches listed below. The [non-QoL Windows release](${source}/releases/latest) contains only upstream Paradev and Windows fixes.`
			: `> **NOTICE** — This is the standard Windows edition. It includes only upstream Paradev and Windows fixes. For the full set of quality-of-life features, including the Chat Agent Marketplace and downloadable chat providers, choose [Windows QoL ${current.version}](${source}/releases/tag/windows-qol-v${current.version}).`,
		"",
		"Windows x64 desktop installer and standalone bridge. The installer is unsigned.",
		"",
	];
	if (isQol && patchLines !== null) {
		lines.push(
			"## This includes the following patches:",
			"",
			...patchLines,
			"",
		);
	}
	if (isQol && providerPacksEnabled) {
		lines.push(
			"To add or restore a provider, download its `.pack.json` asset from this release and import it in Settings → Agents → Chat Agent Marketplace.",
			"",
		);
	}
	lines.push("## Changes in this release", "");
	if (!previous) {
		lines.push(
			"No earlier published release with comparable provenance was found, so no change list is included.",
			"",
		);
	} else {
		const identical =
			previous.windowsCommit === windowsCommit &&
			previous.qolCommit === qolSha &&
			previous.upstreamTag === upstreamTag;
		if (identical) {
			lines.push(
				"No source changes since the previous release; this is a rebuild of the same commits.",
				"",
			);
		} else {
			lines.push(...renderSection("Windows", windowsChanges));
			if (isQol) lines.push(...renderSection("QoL", qolChanges));
		}
		if (previous.upstreamTag !== upstreamTag) {
			if (upstreamChanges) {
				const section = renderSection(
					"Upstream",
					upstreamChanges,
					UPSTREAM_REPOSITORY,
				);
				section.splice(
					2,
					0,
					`Based on [${upstreamTag}](https://github.com/${UPSTREAM_REPOSITORY}/releases/tag/${upstreamTag}), up from ${previous.upstreamTag}: [upstream changes](https://github.com/${UPSTREAM_REPOSITORY}/compare/${previous.upstreamTag}...${upstreamTag})`,
					"",
				);
				lines.push(...section);
			} else {
				lines.push(
					"### Upstream",
					"",
					`- Based on [${upstreamTag}](https://github.com/${UPSTREAM_REPOSITORY}/releases/tag/${upstreamTag}), up from ${previous.upstreamTag}: [upstream changes](https://github.com/${UPSTREAM_REPOSITORY}/compare/${previous.upstreamTag}...${upstreamTag})`,
					"",
				);
			}
		}
	}
	lines.push(
		"## Build details",
		"",
		`- Upstream ${upstreamTag} (\`${upstreamCommit}\`)`,
		`- Windows integration \`${windowsCommit}\``,
		...(isQol ? [`- QoL \`${qolSha}\``] : []),
		`- [Build and verification](${runUrl})`,
	);
	const notes = `${lines.join("\n")}\n`;
	if (Buffer.byteLength(notes) > 125_000) {
		throw new Error("Generated Windows release notes exceed 125000 bytes");
	}
	return notes;
}
