import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { resolveCommand } from "@superset/shared/resolve-command";
import type { UsageAccount, UsageQuotaWindow } from "./types";

const execFileAsync = promisify(execFile);
const FETCH_TIMEOUT_MS = 10_000;

export const MUSE_SIGNED_OUT_DETAIL = "Run `muse login` to sign in.";
export const MUSE_UNAVAILABLE_DETAIL = "No usage quota reported by Muse.";

export interface MuseUsageSummary {
	plan: string | null;
	windows: UsageQuotaWindow[];
	observedAt: Date | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toWindow(
	id: string,
	label: string,
	value: unknown,
): UsageQuotaWindow | null {
	if (!isRecord(value)) return null;
	const usedPercent = value.usedPercent;
	const resetsAtMs = value.resetsAtMs;
	if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) {
		return null;
	}
	const resetsAt =
		typeof resetsAtMs === "number" && Number.isFinite(resetsAtMs)
			? new Date(resetsAtMs)
			: null;
	return {
		id,
		label,
		usedPercent: Math.max(0, Math.round(usedPercent)),
		resetsAt: resetsAt && !Number.isNaN(resetsAt.getTime()) ? resetsAt : null,
	};
}

export function mapMuseUsage(value: unknown): MuseUsageSummary | null {
	if (!isRecord(value) || !isRecord(value.allowance)) return null;
	const allowance = value.allowance;
	const windows = [
		toWindow("window", "Current window", allowance.window),
		toWindow("weekly", "Weekly", allowance.weekly),
	].filter((window): window is UsageQuotaWindow => window !== null);
	if (windows.length === 0) return null;
	const asOfMs = allowance.asOfMs;
	const observedAt =
		typeof asOfMs === "number" && Number.isFinite(asOfMs)
			? new Date(asOfMs)
			: null;
	return {
		plan:
			typeof allowance.tier === "string" && allowance.tier.length > 0
				? allowance.tier
				: null,
		windows,
		observedAt:
			observedAt && !Number.isNaN(observedAt.getTime()) ? observedAt : null,
	};
}

function baseAccount(
	fetchedAt: Date,
): Omit<UsageAccount, "status" | "statusDetail" | "windows" | "plan"> {
	return {
		agent: "muse",
		credentialKind: "subscription",
		accountKey: "muse-cli",
		sourceLabel: "Muse CLI",
		email: null,
		creditsBalance: null,
		extraUsage: null,
		selection: null,
		isDefault: false,
		fetchedAt,
	};
}

export async function fetchMuseAccounts(): Promise<UsageAccount[]> {
	const fetchedAt = new Date();
	let stdout: string;
	try {
		({ stdout } = await execFileAsync(
			resolveCommand("muse"),
			["usage", "--json"],
			{
				cwd: tmpdir(),
				windowsHide: true,
				timeout: FETCH_TIMEOUT_MS,
				maxBuffer: 256 * 1024,
			},
		));
	} catch (error) {
		const failure = error as { code?: unknown; stderr?: unknown };
		if (failure.code === "ENOENT") return [];
		const stderr = typeof failure.stderr === "string" ? failure.stderr : "";
		if (/not logged in/i.test(stderr)) {
			return [
				{
					...baseAccount(fetchedAt),
					plan: null,
					status: "signed_out",
					statusDetail: MUSE_SIGNED_OUT_DETAIL,
					windows: [],
				},
			];
		}
		return [
			{
				...baseAccount(fetchedAt),
				plan: null,
				status: "unavailable",
				statusDetail: MUSE_UNAVAILABLE_DETAIL,
				windows: [],
			},
		];
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return [
			{
				...baseAccount(fetchedAt),
				plan: null,
				status: "unavailable",
				statusDetail: MUSE_UNAVAILABLE_DETAIL,
				windows: [],
			},
		];
	}
	const summary = mapMuseUsage(parsed);
	if (!summary) {
		return [
			{
				...baseAccount(fetchedAt),
				plan: null,
				status: "unavailable",
				statusDetail: MUSE_UNAVAILABLE_DETAIL,
				windows: [],
			},
		];
	}
	return [
		{
			...baseAccount(summary.observedAt ?? fetchedAt),
			plan: summary.plan,
			status: "ok",
			statusDetail: null,
			windows: summary.windows,
		},
	];
}
