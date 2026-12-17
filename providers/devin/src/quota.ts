import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { readFields } from "./protobuf";
import type { UsageAccount, UsageQuotaWindow } from "./usageTypes";

const execFileAsync = promisify(execFile);
const MAX_AGE_MS = 10 * 60_000;
export const DEVIN_SIGNED_OUT_DETAIL = "Run `devin auth login` to sign in.";
export const DEVIN_UNAVAILABLE_DETAIL =
	"No fresh cached Devin status snapshot.";
export const DEVIN_CACHED_SOURCE_LABEL = "Devin CLI · cached snapshot";
const statusCache = z.object({
	version: z.literal(1),
	fetched_at_secs: z.number().int(),
	payload: z.string(),
});

type Identity = { email: string; teamId?: string };

export function devinStatusCacheDir(
	env: NodeJS.ProcessEnv = process.env,
	platform: string = process.platform,
	home: string = homedir(),
): string | null {
	const base =
		platform === "win32"
			? env.LOCALAPPDATA
			: platform === "darwin"
				? join(home, "Library", "Caches")
				: env.XDG_CACHE_HOME || join(home, ".cache");
	return base ? join(base, "devin", "cli") : null;
}

// Devin 3000.15 caches the UserStatus protobuf when "devin auth status" runs.
// The CLI may retain snapshots for other identities.
export function parseDevinStatus(
	value: unknown,
	identity: Identity,
	now: number,
) {
	const cache = statusCache.safeParse(value);
	if (!cache.success) return null;
	const stamp = cache.data.fetched_at_secs * 1000;
	if (stamp > now || now - stamp > MAX_AGE_MS) return null;
	try {
		const user = readFields(Buffer.from(cache.data.payload, "base64"));
		if (user.get(7)?.toString() !== identity.email) return null;
		if (identity.teamId && user.get(5)?.toString() !== identity.teamId)
			return null;
		const planStatus = user.get(13);
		if (!Buffer.isBuffer(planStatus)) return null;
		const plan = readFields(planStatus);
		const planInfo = plan.get(1);
		const info = Buffer.isBuffer(planInfo) ? readFields(planInfo) : null;
		const windows: UsageQuotaWindow[] = [];
		for (const [id, label, remainingField, resetField, hideField] of [
			["daily", "Daily", 14, 17, 36],
			["weekly", "Weekly", 15, 18, 37],
		] as const) {
			if (info?.get(hideField) === 1) continue;
			const reset = plan.get(resetField);
			if (typeof reset !== "number" || reset * 1000 <= now) continue;
			const resetsAt = new Date(reset * 1000);
			if (!Number.isFinite(resetsAt.getTime())) continue;
			const remaining = plan.get(remainingField) ?? 0;
			if (
				typeof remaining !== "number" ||
				!Number.isFinite(remaining) ||
				remaining < 0 ||
				remaining > 100
			)
				continue;
			windows.push({ id, label, usedPercent: 100 - remaining, resetsAt });
		}
		return { windows, fetchedAt: new Date(stamp) };
	} catch {
		return null;
	}
}

async function currentStatus(identity: Identity, dir: string | null) {
	if (!dir) return null;
	const now = Date.now();
	const names = (await readdir(dir).catch(() => [])).filter((name) =>
		/^user_status\.[a-f0-9]+\.bin$/.test(name),
	);
	const candidates = await Promise.all(
		names.map(async (name) => {
			const path = join(dir, name);
			const file = await stat(path).catch(() => null);
			if (
				!file ||
				file.size > 4 * 1024 * 1024 ||
				now - file.mtimeMs > MAX_AGE_MS
			)
				return null;
			return { path, mtimeMs: file.mtimeMs };
		}),
	);
	for (const { path } of candidates
		.filter((file) => file !== null)
		.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
		try {
			const status = parseDevinStatus(
				JSON.parse(await readFile(path, "utf8")),
				identity,
				now,
			);
			if (status) return status;
		} catch {}
	}
	return null;
}

export type DevinQuotaRunner = (
	command: string,
	args: string[],
	options: {
		env?: NodeJS.ProcessEnv;
		cwd: string;
		windowsHide: boolean;
		timeout: number;
		maxBuffer: number;
	},
) => Promise<{ stdout: string }>;

const defaultRunner: DevinQuotaRunner = async (command, args, options) => {
	const { stdout } = await execFileAsync(command, args, options);
	return { stdout: stdout.toString() };
};

export async function fetchDevinAccounts(options: {
	command: string;
	env?: NodeJS.ProcessEnv;
	runner?: DevinQuotaRunner;
	cacheDir?: string | null;
}): Promise<UsageAccount[]> {
	const runner = options.runner ?? defaultRunner;
	const base: UsageAccount = {
		agent: "devin",
		credentialKind: "subscription",
		accountKey: "devin-cli",
		sourceLabel: "Devin CLI",
		email: null,
		plan: null,
		status: "unavailable",
		statusDetail: DEVIN_UNAVAILABLE_DETAIL,
		windows: [],
		creditsBalance: null,
		extraUsage: null,
		selection: null,
		isDefault: false,
		fetchedAt: new Date(),
	};
	let output: string;
	try {
		const { stdout } = await runner(
			options.command,
			["auth", "status", "--process-model", "in-process"],
			{
				env: options.env,
				cwd: tmpdir(),
				windowsHide: true,
				timeout: 10_000,
				maxBuffer: 256 * 1024,
			},
		);
		output = stripVTControlCharacters(stdout);
	} catch (error) {
		const failure = error as {
			code?: unknown;
			stdout?: string;
			stderr?: string;
		};
		if (failure.code === "ENOENT") return [];
		output = stripVTControlCharacters(
			[failure.stdout, failure.stderr].join("\n"),
		);
		if (!/not (logged|signed) in/i.test(output)) return [base];
	}
	if (/not (logged|signed) in/i.test(output))
		return [
			{ ...base, status: "signed_out", statusDetail: DEVIN_SIGNED_OUT_DETAIL },
		];
	const email = /^\s*Email:\s*(\S+@\S+)/im.exec(output)?.[1];
	if (!email) return [base];
	const plan = /^\s*Plan:[ \t]*(.+)$/im.exec(output)?.[1]?.trim() ?? null;
	const teamId = /^\s*Team ID:\s*(\S+)/im.exec(output)?.[1];
	const status = await currentStatus(
		{ email, teamId },
		options.cacheDir === undefined
			? devinStatusCacheDir(options.env ?? process.env)
			: options.cacheDir,
	).catch(() => null);
	const hasQuota = Boolean(status?.windows.length);
	return [
		{
			...base,
			email,
			plan,
			...status,
			sourceLabel: hasQuota ? DEVIN_CACHED_SOURCE_LABEL : base.sourceLabel,
			status: hasQuota ? "ok" : "unavailable",
			statusDetail: hasQuota ? null : DEVIN_UNAVAILABLE_DETAIL,
		},
	];
}
