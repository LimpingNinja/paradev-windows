import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { groupEntriesByDay } from "./leaderboard-days";
import type { UsageLogEntry } from "./parse";
import {
	collectProviderHistoryEntries,
	eligibleHistoryProviders,
	normalizeProviderEntries,
	type ProviderHistoryProvider,
	providerHistoryEnv,
	runWithProviderLease,
	summarizeEntries,
} from "./provider-history";

const tmp = mkdtempSync(join(tmpdir(), "provider-history-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const CUTOFF = Date.parse("2026-06-08T00:00:00.000Z");
const TS = Date.parse("2026-06-14T10:00:00.000Z");

function provider(
	id: string,
	overrides: Partial<ProviderHistoryProvider["manifest"]> = {},
	enabled = true,
): ProviderHistoryProvider {
	return {
		manifest: {
			id,
			harness: `${id}-harness`,
			binary: "example-cli",
			capabilities: ["chat", "history"],
			access: ["usage"],
			engine: { kind: "worker" },
			...overrides,
		},
		directory: join(tmp, id),
		digest: "sha256:test",
		enabled,
	};
}

function rawEntry(overrides: Record<string, unknown> = {}) {
	return {
		agent: "spoofed-agent",
		model: "example-model-1",
		timestampMs: TS,
		cwd: "/repo/app",
		sessionId: "session-1",
		uncachedInput: 100,
		cachedInput: 40,
		cacheWrite5m: 0,
		cacheWrite1h: 0,
		output: 25,
		reasoningOutput: 5,
		costUsd: 0.02,
		...overrides,
	};
}

function deps(
	store: ProviderHistoryProvider[],
	queryWorker: (p: ProviderHistoryProvider) => Promise<unknown>,
	retainedName = "retained.json",
) {
	return {
		home: tmp,
		retainedPath: join(tmp, retainedName),
		env: {},
		now: () => NOW,
		readStore: () => store,
		queryWorker: async (p: ProviderHistoryProvider) => queryWorker(p),
	};
}

test("normalize overwrites the agent and drops invalid entries", () => {
	const [entry] = normalizeProviderEntries(
		[
			rawEntry(),
			rawEntry({ model: "" }),
			rawEntry({ timestampMs: CUTOFF - 1 }),
			rawEntry({ timestampMs: NOW + 48 * 60 * 60 * 1000 }),
			rawEntry({ uncachedInput: 0, cachedInput: 0, output: 0 }),
			"nope",
		],
		"example.studio",
		CUTOFF,
		NOW,
	);
	expect(entry?.agent).toBe("example.studio");
	expect(entry?.model).toBe("example-model-1");
	expect(entry?.costUsd).toBe(0.02);
});

test("normalize clamps negative tokens and drops a bad cost", () => {
	const [entry] = normalizeProviderEntries(
		[rawEntry({ uncachedInput: -50, output: 10, costUsd: -1 })],
		"example.studio",
		CUTOFF,
		NOW,
	);
	expect(entry?.uncachedInput).toBe(0);
	expect(entry?.costUsd).toBeUndefined();
});

test("exact duplicates from one provider are counted once", () => {
	const entries = normalizeProviderEntries(
		[rawEntry(), rawEntry()],
		"example.studio",
		CUTOFF,
		NOW,
	);
	expect(entries).toHaveLength(1);
});

test("only enabled worker providers with approved usage access run", () => {
	const eligible = eligibleHistoryProviders([
		provider("ok.studio"),
		provider("off.studio", {}, false),
		provider("acp.studio", { engine: { kind: "acp" } }),
		provider("chatonly.studio", { capabilities: ["chat"] }),
		provider("noaccess.studio", { access: [] }),
		provider("claude"),
	]);
	expect(eligible.map((p) => p.manifest.id)).toEqual(["ok.studio"]);
});

test("one failing provider does not take down the others", async () => {
	const result = await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps(
			[provider("bad.studio"), provider("good.studio")],
			async (p) => {
				if (p.manifest.id === "bad.studio") throw new Error("worker down");
				return [rawEntry()];
			},
			"isolation.json",
		),
	);
	expect(result.scannedProviders).toBe(2);
	expect(result.entries.map((entry) => entry.agent)).toEqual(["good.studio"]);
});

test("a live muse result marks the built-in reader for suppression", async () => {
	const live = await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps([provider("muse")], async () => [rawEntry()], "muse-live.json"),
	);
	expect([...live.liveBuiltinAgents]).toEqual(["muse"]);
	expect(live.entries).toHaveLength(1);

	const failed = await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps(
			[provider("muse")],
			async () => {
				throw new Error("worker down");
			},
			"muse-failed.json",
		),
	);
	expect(failed.liveBuiltinAgents.size).toBe(0);
	expect(failed.entries).toEqual([]);
});

test("summaries stay after removal and are not added twice", async () => {
	const store = [provider("gone.studio")];
	const first = await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps(store, async () => [rawEntry(), rawEntry()], "gone.json"),
	);
	expect(first.entries).toHaveLength(1);

	const removed = await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps([], async () => [], "gone.json"),
	);
	expect(removed.entries).toHaveLength(1);
	expect(removed.entries[0]?.agent).toBe("gone.studio");
	expect(removed.entries[0]?.uncachedInput).toBe(100);
	expect(removed.entries[0]?.costUsd).toBe(0.02);
});

test("a failed refresh replays retained summaries once", async () => {
	const store = [provider("flaky.studio")];
	await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps(store, async () => [rawEntry()], "flaky.json"),
	);
	const replayed = await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps(
			store,
			async () => {
				throw new Error("worker down");
			},
			"flaky.json",
		),
	);
	expect(replayed.entries).toHaveLength(1);
	expect(replayed.entries[0]?.output).toBe(25);
});

test("a corrupt retained file contributes nothing and never throws", async () => {
	writeFileSync(join(tmp, "corrupt.json"), "{not json", "utf8");
	const result = await collectProviderHistoryEntries(
		{ days: 7, cutoffMs: CUTOFF },
		deps([], async () => [], "corrupt.json"),
	);
	expect(result.entries).toEqual([]);
});

test("a summary is priced only when every source entry was priced", () => {
	const base: UsageLogEntry = {
		agent: "example.studio",
		model: "example-model-1",
		timestampMs: TS,
		cwd: "/repo/app",
		sessionId: "session-1",
		uncachedInput: 10,
		cachedInput: 0,
		cacheWrite5m: 0,
		cacheWrite1h: 0,
		output: 5,
		reasoningOutput: 0,
		costUsd: 0.01,
	};
	const [summary] = summarizeEntries([
		base,
		{ ...base, costUsd: undefined, timestampMs: TS + 1000 },
	]);
	expect(summary?.uncachedInput).toBe(20);
	expect(summary?.costUsd).toBeUndefined();
});

test("history worker env keeps data homes and drops host secrets", () => {
	const env = providerHistoryEnv(
		{
			PATH: "/bin",
			XDG_DATA_HOME: "/data",
			EXAMPLE_CLI_TOKEN: "kept",
			SUPERSET_HOME_DIR: "/host",
			NODE_OPTIONS: "--inspect",
			OTHER_SECRET: "dropped",
		},
		"example-cli",
	);
	expect(env).toEqual({
		PATH: "/bin",
		XDG_DATA_HOME: "/data",
		EXAMPLE_CLI_TOKEN: "kept",
	});
});

test("a lease is held under the query home and always released", async () => {
	const calls: string[] = [];
	const leases = {
		acquire: (id: string, digest: string, home?: string) => {
			calls.push(`acquire:${id}:${digest}:${home}`);
			return { leaseId: "lease-1" };
		},
		release: (leaseId: string, home?: string) => {
			calls.push(`release:${leaseId}:${home}`);
		},
	};
	const held = provider("held.studio");
	await expect(
		runWithProviderLease(held, "/app-home", leases, async () => "ok"),
	).resolves.toBe("ok");
	await expect(
		runWithProviderLease(held, "/app-home", leases, async () => {
			throw new Error("worker down");
		}),
	).rejects.toThrow("worker down");
	expect(calls).toEqual([
		"acquire:held.studio:sha256:test:/app-home",
		"release:lease-1:/app-home",
		"acquire:held.studio:sha256:test:/app-home",
		"release:lease-1:/app-home",
	]);
});

test("without a lease API the query still runs", async () => {
	await expect(
		runWithProviderLease(
			provider("free.studio"),
			undefined,
			undefined,
			async () => 7,
		),
	).resolves.toBe(7);
});

test("provider entries never reach leaderboard days", () => {
	const entry: UsageLogEntry = {
		agent: "example.studio",
		model: "example-model-1",
		timestampMs: TS,
		cwd: null,
		sessionId: "session-1",
		uncachedInput: 10,
		cachedInput: 0,
		cacheWrite5m: 0,
		cacheWrite1h: 0,
		output: 5,
		reasoningOutput: 0,
	};
	expect(groupEntriesByDay([entry])).toEqual([]);
});
