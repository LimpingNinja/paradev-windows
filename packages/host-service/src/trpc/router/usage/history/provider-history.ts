import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isBuiltinUsageAgent } from "../types";
import type { UsageLogEntry } from "./parse";
import { num, toSessionLabel } from "./parse";

export const MAX_PROVIDER_HISTORY_ENTRIES = 200_000;
export const MAX_RETAINED_PROVIDERS = 64;
export const MAX_RETAINED_SUMMARIES_PER_PROVIDER = 5_000;
export const RETAINED_HISTORY_DAYS = 100;
const MAX_RETAINED_FILE_BYTES = 8 * 1024 * 1024;
const MAX_MODEL_LENGTH = 512;
const MAX_SESSION_LENGTH = 512;
const MAX_CWD_LENGTH = 4_096;

/** Built-in agents whose upstream readers read the same local source as the
 * first-party provider packages. A live provider result for one of these
 * replaces the built-in reader for that scan, never adds to it. */
export const PROVIDER_BUILTIN_OVERLAP: ReadonlySet<string> = new Set([
	"muse",
	"devin",
]);

export interface ProviderHistoryProvider {
	manifest: {
		id: string;
		harness: string;
		binary: string;
		capabilities: readonly string[];
		access: readonly string[];
		engine: { kind: string };
	};
	directory: string;
	digest: string;
	enabled: boolean;
}

export interface ProviderHistoryDeps {
	home?: string;
	retainedPath?: string;
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	readStore?: (home?: string) => ProviderHistoryProvider[];
	queryWorker?: (
		provider: ProviderHistoryProvider,
		params: { days: number; cutoffMs: number },
	) => Promise<unknown>;
}

export interface ProviderHistoryResult {
	entries: UsageLogEntry[];
	sessionLabels: Map<string, string>;
	/** Providers a live query was attempted for, success or failure. */
	scannedProviders: number;
	/** Overlap agents (`muse`, `devin`) with a successful live result. The
	 * caller must skip the built-in reader for these in the same scan. */
	liveBuiltinAgents: ReadonlySet<string>;
}

export function usageEntryKey(entry: UsageLogEntry): string {
	return [
		entry.agent,
		entry.sessionId,
		entry.timestampMs,
		entry.model,
		entry.cwd ?? "",
		entry.uncachedInput,
		entry.cachedInput,
		entry.cacheWrite5m,
		entry.cacheWrite1h,
		entry.output,
		entry.reasoningOutput,
		entry.costUsd ?? "",
	].join("\n");
}

export function eligibleHistoryProviders(
	providers: readonly ProviderHistoryProvider[],
): ProviderHistoryProvider[] {
	const seen = new Set<string>();
	const eligible: ProviderHistoryProvider[] = [];
	for (const provider of providers) {
		const { manifest } = provider;
		if (!provider.enabled || seen.has(manifest.id)) continue;
		if (manifest.engine.kind !== "worker") continue;
		if (!manifest.capabilities.includes("history")) continue;
		if (!manifest.access.includes("usage")) continue;
		if (
			isBuiltinUsageAgent(manifest.id) &&
			!PROVIDER_BUILTIN_OVERLAP.has(manifest.id)
		) {
			continue;
		}
		seen.add(manifest.id);
		eligible.push(provider);
	}
	return eligible;
}

function parseTimestampMs(raw: unknown): number {
	if (typeof raw === "number") return Number.isFinite(raw) ? raw : Number.NaN;
	if (typeof raw === "string") return Date.parse(raw);
	return Number.NaN;
}

export function normalizeProviderEntries(
	raw: unknown,
	providerId: string,
	cutoffMs: number,
	nowMs: number,
	sessionLabels?: Map<string, string>,
): UsageLogEntry[] {
	if (!Array.isArray(raw)) return [];
	const entries: UsageLogEntry[] = [];
	const seen = new Set<string>();
	const maxMs = nowMs + 26 * 60 * 60 * 1000;
	for (const item of raw.slice(0, MAX_PROVIDER_HISTORY_ENTRIES)) {
		if (typeof item !== "object" || item === null) continue;
		const record = item as Record<string, unknown>;
		if (
			typeof record.model !== "string" ||
			!record.model ||
			record.model.length > MAX_MODEL_LENGTH
		) {
			continue;
		}
		const timestampMs = parseTimestampMs(record.timestampMs);
		if (
			!Number.isFinite(timestampMs) ||
			timestampMs < cutoffMs ||
			timestampMs > maxMs
		) {
			continue;
		}
		const uncachedInput = num(record.uncachedInput);
		const cachedInput = num(record.cachedInput);
		const cacheWrite5m = num(record.cacheWrite5m);
		const cacheWrite1h = num(record.cacheWrite1h);
		const output = num(record.output);
		if (
			uncachedInput + cachedInput + cacheWrite5m + cacheWrite1h + output ===
			0
		) {
			continue;
		}
		const sessionId =
			typeof record.sessionId === "string" &&
			record.sessionId &&
			record.sessionId.length <= MAX_SESSION_LENGTH
				? record.sessionId
				: `${providerId}:session`;
		const costUsd =
			typeof record.costUsd === "number" &&
			Number.isFinite(record.costUsd) &&
			record.costUsd >= 0
				? record.costUsd
				: undefined;
		const entry: UsageLogEntry = {
			agent: providerId,
			model: record.model,
			timestampMs,
			cwd:
				typeof record.cwd === "string" && record.cwd.length <= MAX_CWD_LENGTH
					? record.cwd
					: null,
			sessionId,
			uncachedInput,
			cachedInput,
			cacheWrite5m,
			cacheWrite1h,
			output,
			reasoningOutput: num(record.reasoningOutput),
			...(costUsd !== undefined ? { costUsd } : {}),
		};
		const key = usageEntryKey(entry);
		if (seen.has(key)) continue;
		seen.add(key);
		entries.push(entry);
		if (sessionLabels && !sessionLabels.has(sessionId)) {
			const label = toSessionLabel(record.sessionLabel);
			if (label) sessionLabels.set(sessionId, label);
		}
	}
	return entries;
}

function dayKey(timestampMs: number): string {
	const date = new Date(timestampMs);
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${month}-${day}`;
}

type RetainedSummary = Omit<UsageLogEntry, "agent">;

interface RetainedFile {
	version: 1;
	providers: Record<
		string,
		{ updatedAtMs: number; summaries: RetainedSummary[] }
	>;
}

/** One stored row per local day, model, session and cwd. The row is priced
 * only when every source entry carried a real cost; a partial sum would
 * read as the full cost. */
export function summarizeEntries(
	entries: readonly UsageLogEntry[],
): RetainedSummary[] {
	const groups = new Map<string, RetainedSummary & { priced: boolean }>();
	for (const entry of entries) {
		const key = [
			dayKey(entry.timestampMs),
			entry.model,
			entry.sessionId,
			entry.cwd ?? "",
		].join("\n");
		let group = groups.get(key);
		if (!group) {
			group = {
				model: entry.model,
				timestampMs: entry.timestampMs,
				cwd: entry.cwd,
				sessionId: entry.sessionId,
				uncachedInput: 0,
				cachedInput: 0,
				cacheWrite5m: 0,
				cacheWrite1h: 0,
				output: 0,
				reasoningOutput: 0,
				priced: true,
			};
			groups.set(key, group);
		}
		group.timestampMs = Math.max(group.timestampMs, entry.timestampMs);
		group.uncachedInput += entry.uncachedInput;
		group.cachedInput += entry.cachedInput;
		group.cacheWrite5m += entry.cacheWrite5m;
		group.cacheWrite1h += entry.cacheWrite1h;
		group.output += entry.output;
		group.reasoningOutput += entry.reasoningOutput;
		if (entry.costUsd === undefined) {
			group.priced = false;
		} else {
			group.costUsd = (group.costUsd ?? 0) + entry.costUsd;
		}
	}
	return [...groups.values()].map(({ priced, ...summary }) =>
		priced ? summary : { ...summary, costUsd: undefined },
	);
}

function normalizeRetained(raw: unknown): RetainedFile {
	const empty: RetainedFile = { version: 1, providers: {} };
	if (typeof raw !== "object" || raw === null) return empty;
	const file = raw as Partial<RetainedFile>;
	if (
		file.version !== 1 ||
		typeof file.providers !== "object" ||
		!file.providers
	) {
		return empty;
	}
	const providers: RetainedFile["providers"] = {};
	for (const [id, record] of Object.entries(file.providers).slice(
		0,
		MAX_RETAINED_PROVIDERS,
	)) {
		if (!id || typeof record !== "object" || record === null) continue;
		const summaries = normalizeProviderEntries(
			record.summaries,
			id,
			0,
			Number.MAX_SAFE_INTEGER - 26 * 60 * 60 * 1000,
		)
			.map(({ agent: _agent, ...summary }) => summary)
			.slice(0, MAX_RETAINED_SUMMARIES_PER_PROVIDER);
		providers[id] = {
			updatedAtMs:
				typeof record.updatedAtMs === "number" &&
				Number.isFinite(record.updatedAtMs)
					? record.updatedAtMs
					: 0,
			summaries,
		};
	}
	return { version: 1, providers };
}

async function loadRetained(path: string): Promise<RetainedFile> {
	try {
		if ((await stat(path)).size > MAX_RETAINED_FILE_BYTES) {
			return { version: 1, providers: {} };
		}
		return normalizeRetained(JSON.parse(await readFile(path, "utf8")));
	} catch {
		return { version: 1, providers: {} };
	}
}

async function saveRetained(path: string, file: RetainedFile): Promise<void> {
	const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(tmp, `${JSON.stringify(file)}\n`, "utf8");
		await rename(tmp, path);
	} catch {
		await rm(tmp, { force: true }).catch(() => undefined);
	}
}

function pruneRetained(file: RetainedFile, nowMs: number): void {
	const oldest = nowMs - RETAINED_HISTORY_DAYS * 24 * 60 * 60 * 1000;
	for (const [id, record] of Object.entries(file.providers)) {
		record.summaries = record.summaries
			.filter((summary) => summary.timestampMs >= oldest)
			.sort((a, b) => b.timestampMs - a.timestampMs)
			.slice(0, MAX_RETAINED_SUMMARIES_PER_PROVIDER);
		if (record.summaries.length === 0) delete file.providers[id];
	}
	const ids = Object.keys(file.providers).sort(
		(a, b) =>
			(file.providers[b]?.updatedAtMs ?? 0) -
			(file.providers[a]?.updatedAtMs ?? 0),
	);
	for (const id of ids.slice(MAX_RETAINED_PROVIDERS)) {
		delete file.providers[id];
	}
}

function retainedEntries(
	file: RetainedFile,
	providerId: string,
	cutoffMs: number,
): UsageLogEntry[] {
	return (file.providers[providerId]?.summaries ?? [])
		.filter((summary) => summary.timestampMs >= cutoffMs)
		.map((summary) => ({ ...summary, agent: providerId }));
}

const BASE_ENV_KEYS = new Set([
	"PATH",
	"HOME",
	"USERPROFILE",
	"HOMEDRIVE",
	"HOMEPATH",
	"SYSTEMROOT",
	"WINDIR",
	"APPDATA",
	"LOCALAPPDATA",
	"TEMP",
	"TMP",
	"TMPDIR",
	"SHELL",
	"COMSPEC",
	"PATHEXT",
	"LANG",
	"LANGUAGE",
	"LC_ALL",
	"XDG_CONFIG_HOME",
	"XDG_CACHE_HOME",
	"XDG_DATA_HOME",
	"TERM",
	"PROGRAMFILES",
	"PROGRAMFILES(X86)",
	"PROGRAMDATA",
	"USERNAME",
	"USER",
	"NUMBER_OF_PROCESSORS",
	"PROCESSOR_ARCHITECTURE",
	"NO_COLOR",
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
]);

export function providerHistoryEnv(
	env: NodeJS.ProcessEnv,
	binary: string,
): NodeJS.ProcessEnv {
	const prefix = `${binary.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}_`;
	return Object.fromEntries(
		Object.entries(env).filter(([key, value]) => {
			const upper = key.toUpperCase();
			return (
				value !== undefined &&
				(BASE_ENV_KEYS.has(upper) || upper.startsWith(prefix)) &&
				!/^(?:NODE_OPTIONS|ELECTRON_|SUPERSET_|PARADEV_)/.test(upper)
			);
		}),
	);
}

export interface ProviderLeaseApi {
	acquire: (id: string, digest: string, home?: string) => { leaseId: string };
	release: (leaseId: string, home?: string) => void;
}

/** Holds the provider version for one query, so removal or garbage
 * collection cannot delete the worker files under a running history read.
 * A failed release must not turn a good result into a failed scan. */
export async function runWithProviderLease<T>(
	provider: Pick<ProviderHistoryProvider, "digest"> & {
		manifest: Pick<ProviderHistoryProvider["manifest"], "id">;
	},
	home: string | undefined,
	leases: ProviderLeaseApi | undefined,
	run: () => Promise<T>,
): Promise<T> {
	if (!leases) return run();
	const lease = leases.acquire(provider.manifest.id, provider.digest, home);
	try {
		return await run();
	} finally {
		try {
			leases.release(lease.leaseId, home);
		} catch {}
	}
}

interface ProviderRuntime {
	readStore: (home?: string) => ProviderHistoryProvider[];
	resolveHome: () => string;
	queryWorker: (
		provider: ProviderHistoryProvider,
		params: { days: number; cutoffMs: number },
		home: string | undefined,
	) => Promise<unknown>;
}

let runtimePromise: Promise<ProviderRuntime | undefined> | undefined;

function loadProviderRuntime(
	env: NodeJS.ProcessEnv,
): Promise<ProviderRuntime | undefined> {
	runtimePromise ??= (async () => {
		try {
			const [setup, runtime] = await Promise.all([
				import("@superset/agent-setup"),
				import("@superset/chat-runtime"),
			]);
			const setupModule = setup as unknown as Record<string, unknown>;
			const runtimeModule = runtime as unknown as Record<string, unknown>;
			if (
				typeof setupModule.readProviderStore !== "function" ||
				typeof setupModule.resolveAppHomeDir !== "function" ||
				typeof runtimeModule.queryProviderWorker !== "function"
			) {
				return undefined;
			}
			const readProviderStore = setupModule.readProviderStore as (
				home?: string,
			) => ProviderHistoryProvider[];
			const resolveAppHomeDir = setupModule.resolveAppHomeDir as () => string;
			const queryProviderWorker = runtimeModule.queryProviderWorker as (
				options: Record<string, unknown>,
				method: "history",
				params: { days: number; cutoffMs: number },
			) => Promise<unknown>;
			const leases: ProviderLeaseApi | undefined =
				typeof setupModule.acquireProviderLease === "function" &&
				typeof setupModule.releaseProviderLease === "function"
					? {
							acquire:
								setupModule.acquireProviderLease as ProviderLeaseApi["acquire"],
							release:
								setupModule.releaseProviderLease as ProviderLeaseApi["release"],
						}
					: undefined;
			return {
				readStore: readProviderStore,
				resolveHome: resolveAppHomeDir,
				queryWorker: (provider, params, home) =>
					runWithProviderLease(provider, home, leases, async () => {
						const active = readProviderStore(home).some(
							(entry) =>
								entry.enabled &&
								entry.digest === provider.digest &&
								entry.manifest.id === provider.manifest.id,
						);
						if (!active) {
							throw new Error("Provider changed before its history read.");
						}
						return queryProviderWorker(
							{
								entry: join(provider.directory, "worker.mjs"),
								command: provider.manifest.binary,
								env: providerHistoryEnv(env, provider.manifest.binary),
								cwd: homedir(),
								resolveAttachment: async () => null,
								pluginMcpServers: () => [],
							},
							"history",
							params,
						);
					}),
			} satisfies ProviderRuntime;
		} catch {
			runtimePromise = undefined;
			return undefined;
		}
	})();
	return runtimePromise;
}

export async function collectProviderHistoryEntries(
	params: { days: number; cutoffMs: number },
	deps: ProviderHistoryDeps = {},
): Promise<ProviderHistoryResult> {
	const empty: ProviderHistoryResult = {
		entries: [],
		sessionLabels: new Map(),
		scannedProviders: 0,
		liveBuiltinAgents: new Set(),
	};
	const env = deps.env ?? process.env;
	if (env.SUPERSET_HOST_RUN_MODE === "sandbox") return empty;
	const now = deps.now ?? Date.now;
	const nowMs = now();

	let readStore = deps.readStore;
	let queryWorker = deps.queryWorker;
	let home = deps.home;
	if (!readStore || !queryWorker || (!home && !deps.retainedPath)) {
		const runtime = await loadProviderRuntime(env);
		if (!runtime && (!readStore || !queryWorker)) return empty;
		readStore ??= runtime?.readStore;
		home ??= runtime?.resolveHome();
		if (!queryWorker && runtime) {
			const boundHome = home;
			queryWorker = (provider, params) =>
				runtime.queryWorker(provider, params, boundHome);
		}
	}
	if (!readStore || !queryWorker) return empty;

	const retainedPath =
		deps.retainedPath ??
		(home ? join(home, "usage", "provider-history.json") : undefined);
	const retained = retainedPath
		? await loadRetained(retainedPath)
		: { version: 1 as const, providers: {} };

	let store: ProviderHistoryProvider[] = [];
	try {
		store = readStore(home);
	} catch {
		store = [];
	}
	const eligible = eligibleHistoryProviders(store);
	const eligibleIds = new Set(eligible.map((p) => p.manifest.id));
	const sessionLabels = new Map<string, string>();
	const liveBuiltinAgents = new Set<string>();
	const entries: UsageLogEntry[] = [];
	let retainedChanged = false;

	const results = await Promise.allSettled(
		eligible.map(async (provider) => {
			const labels = new Map<string, string>();
			const raw = await queryWorker(provider, params);
			return {
				provider,
				labels,
				entries: normalizeProviderEntries(
					raw,
					provider.manifest.id,
					params.cutoffMs,
					nowMs,
					labels,
				),
			};
		}),
	);
	for (const [index, result] of results.entries()) {
		const provider = eligible[index];
		if (!provider) continue;
		const id = provider.manifest.id;
		if (result.status === "fulfilled") {
			for (const entry of result.value.entries) entries.push(entry);
			for (const [sessionId, label] of result.value.labels) {
				if (!sessionLabels.has(sessionId)) {
					sessionLabels.set(sessionId, label);
				}
			}
			if (PROVIDER_BUILTIN_OVERLAP.has(id)) {
				liveBuiltinAgents.add(id);
			} else if (retainedPath) {
				const kept = (retained.providers[id]?.summaries ?? []).filter(
					(summary) => summary.timestampMs < params.cutoffMs,
				);
				retained.providers[id] = {
					updatedAtMs: nowMs,
					summaries: [...kept, ...summarizeEntries(result.value.entries)],
				};
				retainedChanged = true;
			}
		} else if (!PROVIDER_BUILTIN_OVERLAP.has(id)) {
			for (const entry of retainedEntries(retained, id, params.cutoffMs)) {
				entries.push(entry);
			}
		}
	}
	for (const id of Object.keys(retained.providers)) {
		if (eligibleIds.has(id) || PROVIDER_BUILTIN_OVERLAP.has(id)) continue;
		for (const entry of retainedEntries(retained, id, params.cutoffMs)) {
			entries.push(entry);
		}
	}
	if (retainedPath && retainedChanged) {
		pruneRetained(retained, nowMs);
		await saveRetained(retainedPath, retained);
	}
	return {
		entries,
		sessionLabels,
		scannedProviders: eligible.length,
		liveBuiltinAgents,
	};
}
