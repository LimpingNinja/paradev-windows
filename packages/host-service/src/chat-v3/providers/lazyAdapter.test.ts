import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { UserContent } from "@superset/chat/protocol";
import {
	type AdapterEvent,
	createProviderWorker,
	type HarnessAdapter,
} from "@superset/chat-runtime";
import {
	createTestRuntime,
	journalEnvelopes,
	waitFor,
} from "@superset/chat-runtime/testing";
import { lazyWorkerAdapter, MAX_PENDING_PROVIDER_ACTIONS } from "./adapter";
import { loadWithLastKnown, mergeScopedQuotaAccounts } from "./index";

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function fake(log: string[]): HarnessAdapter {
	return {
		start() {
			log.push("start");
			return (async function* () {
				yield {
					kind: "session",
					session: { status: "idle" },
				} as AdapterEvent;
			})();
		},
		prompt(content: UserContent[]) {
			log.push(
				`prompt:${content.map((c) => (c.type === "text" ? c.text : c.type)).join(",")}`,
			);
		},
		cancelTurn() {
			log.push("cancel");
		},
		respondToApproval(id) {
			log.push(`approval:${id}`);
		},
		async setMode(mode) {
			log.push(`mode:${mode}`);
			return true;
		},
		async startSelections() {
			return { modelId: "actual-model", modeId: "actual-mode" };
		},
		async dispose() {
			log.push("dispose");
		},
	};
}

async function first(adapter: HarnessAdapter) {
	return adapter.start({ cwd: "/w" })[Symbol.asyncIterator]().next();
}

test("workers receive host trust only for the bound session folder", async () => {
	for (const trustedFolder of [undefined, "/other", "/w"]) {
		const inner = fake([]);
		const start = inner.start;
		const adapter = lazyWorkerAdapter(
			async () => ({
				...inner,
				start(options) {
					expect(options.workspaceTrusted === true).toBe(
						trustedFolder === "/w",
					);
					return start(options);
				},
			}),
			trustedFolder,
		);
		await first(adapter);
		await adapter.dispose();
	}
});

test("an immediate prompt waits for startup and runs once, after start, in order", async () => {
	const log: string[] = [];
	const gate = deferred<HarnessAdapter>();
	const adapter = lazyWorkerAdapter(() => gate.promise);
	const started = first(adapter);
	adapter.prompt([{ type: "text", text: "one" }]);
	adapter.prompt([{ type: "text", text: "two" }]);
	adapter.respondToApproval("a1", { type: "accept" });
	expect(log).toEqual([]);
	gate.resolve(fake(log));
	await started;
	expect(log).toEqual(["start", "prompt:one", "prompt:two", "approval:a1"]);
	await adapter.dispose();
});

test("startSelections waits for the worker and returns its selections", async () => {
	const gate = deferred<HarnessAdapter>();
	const adapter = lazyWorkerAdapter(() => gate.promise);
	const selections = adapter.startSelections?.();
	gate.resolve(fake([]));
	await expect(selections).resolves.toEqual({
		modelId: "actual-model",
		modeId: "actual-mode",
	});
	await expect(adapter.setMode("review")).resolves.toBe(true);
	await adapter.dispose();
});

test("cancel before startup is delivered after the queued prompt so the turn can settle", async () => {
	const log: string[] = [];
	const gate = deferred<HarnessAdapter>();
	const adapter = lazyWorkerAdapter(() => gate.promise);
	const started = first(adapter);
	adapter.prompt([{ type: "text", text: "never" }]);
	adapter.cancelTurn();
	gate.resolve(fake(log));
	await started;
	expect(log).toEqual(["start", "prompt:never", "cancel"]);
	await adapter.dispose();
});

test("cancel after creation but before start is not lost", async () => {
	const log: string[] = [];
	const inner = fake(log);
	const adapter = lazyWorkerAdapter(async () => inner);
	await adapter.startSelections?.();
	adapter.prompt([{ type: "text", text: "early" }]);
	adapter.cancelTurn();
	expect(log).toEqual([]);
	await first(adapter);
	expect(log).toEqual(["start", "prompt:early", "cancel"]);
	await adapter.dispose();
});

test("the startup queue is bounded", async () => {
	const gate = deferred<HarnessAdapter>();
	const adapter = lazyWorkerAdapter(() => gate.promise);
	for (let i = 0; i < MAX_PENDING_PROVIDER_ACTIONS; i++)
		adapter.prompt([{ type: "text", text: `p${i}` }]);
	expect(() => adapter.prompt([{ type: "text", text: "overflow" }])).toThrow(
		"queue is full",
	);
	gate.resolve(fake([]));
	await adapter.dispose();
});

test("a failed startup rejects start and later calls instead of queueing forever", async () => {
	const adapter = lazyWorkerAdapter(async () => {
		throw new Error("cli missing");
	});
	await expect(first(adapter)).rejects.toThrow("cli missing");
	expect(() => adapter.prompt([{ type: "text", text: "x" }])).toThrow(
		"cli missing",
	);
	await expect(adapter.setMode("m")).rejects.toThrow("cli missing");
	await adapter.dispose();
});

test("dispose during startup closes the created worker and rejects start", async () => {
	const log: string[] = [];
	const gate = deferred<HarnessAdapter>();
	const adapter = lazyWorkerAdapter(() => gate.promise);
	const started = first(adapter);
	const disposed = adapter.dispose();
	gate.resolve(fake(log));
	await expect(started).rejects.toThrow("closed during provider startup");
	await disposed;
	expect(log).toEqual(["dispose"]);
});

function account(over: Record<string, unknown> = {}) {
	return {
		agent: "example.studio",
		credentialKind: "subscription",
		accountKey: "default",
		quotaIdentity: "acct-1",
		sourceLabel: "Example",
		label: null,
		email: "a@example.com",
		plan: null,
		status: "ok",
		statusDetail: null,
		windows: [],
		creditsBalance: null,
		extraUsage: null,
		selection: null,
		isDefault: false,
		fetchedAt: new Date(),
		...over,
	} as never;
}

test("quota from two profiles keeps distinct accounts and dedupes the same one", () => {
	const same = mergeScopedQuotaAccounts([
		{ configId: "c1", accounts: [account()] },
		{ configId: "c2", accounts: [account()] },
	]);
	expect(same).toHaveLength(1);
	const distinct = mergeScopedQuotaAccounts([
		{ configId: "c1", accounts: [account()] },
		{
			configId: "c2",
			accounts: [account({ quotaIdentity: "acct-2", email: "b@example.com" })],
		},
	]);
	expect(distinct).toHaveLength(2);
	expect(distinct.map((a) => a.accountKey)).toEqual(["default", "default@c2"]);
});

test("a failed quota refresh keeps the last known reading with its original timestamp, per owner key", async () => {
	const cache = new Map();
	const fetchedAt = new Date("2026-01-01T00:00:00.000Z");
	const known = [
		account({
			fetchedAt,
			windows: [
				{
					id: "weekly",
					label: "Weekly",
					usedPercent: 40,
					resetsAt: new Date("2026-01-08T00:00:00.000Z"),
				},
			],
		}),
	] as never[];
	let now = 1_000_000;
	const clock = () => now;
	await loadWithLastKnown(cache, "owner-a", false, async () => known, clock);
	now += 10 * 60_000;
	const stale = await loadWithLastKnown(
		cache,
		"owner-a",
		true,
		async () => {
			throw new Error("vendor down");
		},
		clock,
	);
	expect(stale).toBe(known);
	expect(stale[0]?.fetchedAt).toBe(fetchedAt);
	expect(stale[0]?.windows[0]?.usedPercent).toBe(40);
	const otherOwner = await loadWithLastKnown(
		cache,
		"owner-b",
		true,
		async () => {
			throw new Error("vendor down");
		},
		clock,
	);
	expect(otherOwner).toEqual([]);
});

const exampleWorker = resolve(
	import.meta.dir,
	"../../../../../providers/dist/example.studio/worker.mjs",
);
test.skipIf(!existsSync(exampleWorker))(
	"cancelling during lazy worker startup settles the live session and the next prompt runs",
	async () => {
		const cwd = mkdtempSync(join(tmpdir(), "lazy-cancel-"));
		const gate = deferred<void>();
		const harnesses = new Map([
			[
				"lazy-example",
				() =>
					lazyWorkerAdapter(async () => {
						await gate.promise;
						return createProviderWorker({
							entry: exampleWorker,
							command: "example-agent",
							env: { ...process.env },
							cwd,
							resolveAttachment: async () => null,
							pluginMcpServers: () => [],
						});
					}),
			],
		]);
		const runtime = createTestRuntime({ harnesses });
		try {
			const { sessionId } = runtime.commands.createSession({
				commandId: randomUUID(),
				scopeId: randomUUID(),
				harness: "lazy-example",
				cwd,
			});
			runtime.live
				.require(sessionId)
				.prompt([{ type: "text", text: "cancel me" }], randomUUID());
			runtime.live.require(sessionId).cancelTurn();
			gate.resolve();
			await waitFor(
				() =>
					runtime.live.get(sessionId)?.state.status === "idle" &&
					runtime.live.require(sessionId).turn?.status !== "running" &&
					journalEnvelopes(runtime, sessionId).some(
						({ event }) =>
							event.type === "turn" && event.turn.status === "interrupted",
					),
			);
			runtime.live
				.require(sessionId)
				.prompt([{ type: "text", text: "ping again" }], randomUUID());
			await waitFor(() =>
				journalEnvelopes(runtime, sessionId).some(
					({ event }) =>
						event.type === "item" &&
						event.item.kind === "agent_message" &&
						String(event.item.text).includes("ping again"),
				),
			);
		} finally {
			await runtime.dispose();
			rmSync(cwd, { recursive: true, force: true });
		}
	},
);
