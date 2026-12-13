import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdapterEvent, HarnessAdapter } from "../harness/types";
import { createTestRuntime } from "../testing/testRuntime";
import { journalEnvelopes, waitFor } from "../testing/testUtils";
import {
	createProviderWorker,
	type ProviderWorkerOptions,
	queryProviderWorker,
} from "./proxy";

const FIXTURE = fileURLToPath(
	new URL("./fixtures/echoWorker.ts", import.meta.url),
);
const CWD = tmpdir();

function fixtureOptions(
	overrides: Partial<ProviderWorkerOptions> = {},
): ProviderWorkerOptions {
	return {
		entry: FIXTURE,
		command: "fixture-cli",
		env: { ...process.env },
		cwd: CWD,
		...overrides,
	};
}

type Drain = {
	iterator: AsyncIterator<AdapterEvent>;
	next: () => Promise<AdapterEvent>;
};

function drain(adapter: HarnessAdapter, cwd = CWD): Drain {
	const iterator = adapter.start({ cwd })[Symbol.asyncIterator]();
	return {
		iterator,
		next: async () => {
			const result = await iterator.next();
			if (result.done) throw new Error("event stream ended early");
			return result.value;
		},
	};
}

const RAW_WORKER = `
import readline from "node:readline";
const mode = process.env.RAW_MODE || "";
if (mode === "not-json") {
  process.stdout.write("hello world\\n");
}
let turnSeq = 0;
let discoverSeq = 0;
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
const sessionEvent = { jsonrpc: "2.0", method: "event", params: { event: { kind: "session", session: { status: "idle", harnessSessionId: "raw-1" } } } };
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let frame;
  try { frame = JSON.parse(line); } catch { return; }
  if (mode === "silent") return;
  if (frame.method === "hello") {
    const nonce = mode === "bad-nonce" ? "wrong" : frame.params.nonce;
    const api = mode === "bad-api" ? 99 : 1;
    send({ jsonrpc: "2.0", id: frame.id, result: { api, nonce, features: [] } });
    if (mode === "early-event") send(sessionEvent);
    return;
  }
  if (frame.method === "models" || frame.method === "quota" || frame.method === "history") {
    if (mode === "history-large" && frame.method === "history") {
      const rows = Array.from({ length: 1667 }, (_, index) => ({
        id: "row-" + index,
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: "2026-01-01T00:01:00.000Z",
        model: "fixture-1",
        providerSessionId: "session-" + index,
        sessionLabel: "Fixture " + index,
        projectId: null,
        cwd: "/tmp/fixture",
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 2,
        costUsd: 0,
        source: "fixture",
      }));
      send({ jsonrpc: "2.0", id: frame.id, result: rows });
    }
    return;
  }
  if (frame.method === "discoverModels") {
    discoverSeq += 1;
    const reply = () => send({ jsonrpc: "2.0", id: frame.id, result: [{ id: "m", label: "M", options: [{ id: "m1", label: "M1" }] }] });
    if (mode === "slow-discover" && discoverSeq === 1) setTimeout(reply, 250);
    else reply();
    return;
  }
  if (frame.method === "prompt") {
    if (mode === "prompt-error") {
      send({ jsonrpc: "2.0", id: frame.id, error: { code: -32603, message: "prompt boom" } });
      return;
    }
    if (mode === "mode-error" || mode === "delay-start") {
      const turnId = "turn-" + (++turnSeq);
      send({ jsonrpc: "2.0", id: frame.id, result: { accepted: true } });
      send({ jsonrpc: "2.0", method: "event", params: { event: { kind: "turn", turn: { id: turnId, status: "running", startedAtMs: 1 } } } });
      send({ jsonrpc: "2.0", method: "event", params: { event: { kind: "item", turnId, item: { id: "item-" + turnSeq, kind: "agent_message", startedAtMs: 1, text: "ok" } } } });
      send({ jsonrpc: "2.0", method: "event", params: { event: { kind: "turn", turn: { id: turnId, status: "completed", startedAtMs: 1, completedAtMs: 2 } } } });
    }
    return;
  }
  if (frame.method === "setMode") {
    if (mode === "mode-error") {
      send({ jsonrpc: "2.0", id: frame.id, error: { code: -32603, message: "mode boom" } });
    }
    return;
  }
  if (frame.method === "dispose") {
    send({ jsonrpc: "2.0", id: frame.id, result: { disposed: true } });
    return;
  }
  if (frame.method === "start") {
    if (mode === "delay-start") {
      send(sessionEvent);
      setTimeout(() => send({ jsonrpc: "2.0", id: frame.id, result: { started: true } }), 150);
      return;
    }
    send({ jsonrpc: "2.0", id: frame.id, result: { started: true } });
    if (mode === "invalid-event") {
      send({ jsonrpc: "2.0", method: "event", params: { event: { kind: "item" } } });
    }
    if (mode === "oversize-after-start") {
      process.stdout.write("x".repeat(4096) + "\\n");
    }
    if (mode === "stderr-secret-die") {
      process.stderr.write("SECRET_TOKEN_XYZ\\n", () => process.exit(3));
    }
    if (mode === "prompt-error" || mode === "mode-error") send(sessionEvent);
  }
});
`;

function rawWorkerOptions(mode: string): ProviderWorkerOptions {
	const dir = mkdtempSync(join(tmpdir(), "provider-worker-raw-"));
	const entry = join(dir, "worker.mjs");
	writeFileSync(entry, RAW_WORKER);
	return fixtureOptions({
		entry,
		env: { ...process.env, RAW_MODE: mode },
	});
}

describe("createProviderWorker", () => {
	test("runs a full turn through the worker process", async () => {
		let spawnedPid: number | undefined;
		const adapter = createProviderWorker(
			fixtureOptions({
				onSpawn: (pid) => {
					spawnedPid = pid;
				},
				pluginMcpServers: () => [
					{ name: "fixture-tools", command: "tool", args: [], env: {} },
				],
			}),
		);
		const events = drain(adapter);
		expect(await events.next()).toMatchObject({
			kind: "session",
			session: { status: "idle", harnessSessionId: "fixture-native-1" },
		});
		expect(spawnedPid).toBeGreaterThan(0);

		adapter.prompt([{ type: "text", text: "hello" }]);
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { id: "turn-1", status: "running" },
		});
		const reply = await events.next();
		expect(reply).toMatchObject({
			kind: "item",
			item: { kind: "agent_message" },
		});
		if (reply.kind === "item" && reply.item.kind === "agent_message") {
			expect(reply.item.text).toContain("HELLO");
			expect(reply.item.text).toContain("cli:fixture-cli");
			expect(reply.item.text).toContain("mcp:fixture-tools");
		}
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { status: "completed" },
		});

		expect(await adapter.setMode("plan")).toBe(true);
		expect(await events.next()).toMatchObject({
			kind: "session",
			session: { modeId: "plan" },
		});
		expect(await adapter.setMode("refuse")).toBe(false);
		expect(
			await adapter.steer?.([{ type: "text", text: "accept-steer" }]),
		).toBe(true);
		expect(await adapter.steer?.([{ type: "text", text: "other" }])).toBe(
			false,
		);
		expect(await adapter.startSelections?.()).toEqual({});
		expect(await adapter.discoverModels?.(CWD)).toHaveLength(1);
		expect(await adapter.discoverSessions?.({ cwd: CWD })).toMatchObject({
			supported: true,
		});

		await adapter.dispose();
		await adapter.dispose();
		expect((await events.iterator.next()).done).toBe(true);
		expect(() => adapter.prompt([{ type: "text", text: "late" }])).toThrow(
			"disposed",
		);
	});

	test("resolves attachments through the host", async () => {
		const adapter = createProviderWorker(
			fixtureOptions({
				resolveAttachment: async () => ({
					path: "C:/tmp/a.png",
					mimeType: "image/png",
					data: "aGVsbG8=",
				}),
			}),
		);
		const events = drain(adapter);
		await events.next();
		adapter.prompt([
			{ type: "text", text: "look" },
			{
				type: "attachment",
				attachmentId: "att-1",
				name: "a.png",
				mimeType: "image/png",
			},
		]);
		await events.next();
		const reply = await events.next();
		if (reply.kind === "item" && reply.item.kind === "agent_message") {
			expect(reply.item.text).toContain("attachment:a.png:image/png:8");
		} else {
			throw new Error("expected an agent message");
		}
		await adapter.dispose();
	});

	test("cancels a running turn and keeps the worker usable", async () => {
		const adapter = createProviderWorker(fixtureOptions());
		const events = drain(adapter);
		await events.next();
		adapter.prompt([{ type: "text", text: "hang" }]);
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { status: "running" },
		});
		adapter.cancelTurn();
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { id: "turn-1", status: "interrupted" },
		});
		adapter.prompt([{ type: "text", text: "after" }]);
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { id: "turn-2", status: "running" },
		});
		await events.next();
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { id: "turn-2", status: "completed" },
		});
		await adapter.dispose();
	});

	test("a cancel before the worker is ready settles the queued prompt", async () => {
		const adapter = createProviderWorker(fixtureOptions());
		const events = drain(adapter);
		adapter.prompt([{ type: "text", text: "hang" }]);
		adapter.cancelTurn();
		const running = await events.next();
		expect(running).toMatchObject({
			kind: "turn",
			turn: { status: "running" },
		});
		if (running.kind !== "turn") throw new Error("expected a running turn");
		expect(running.turn.id).toStartWith("provider-worker-cancelled:");
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { id: running.turn.id, status: "interrupted" },
		});
		expect(await events.next()).toMatchObject({ kind: "session" });
		adapter.prompt([{ type: "text", text: "later" }]);
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { id: "turn-1", status: "running" },
		});
		await events.next();
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { status: "completed" },
		});
		await adapter.dispose();
	});

	test("worker death fails the event stream so the session settles", async () => {
		const adapter = createProviderWorker(fixtureOptions());
		const events = drain(adapter);
		await events.next();
		adapter.prompt([{ type: "text", text: "die" }]);
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { status: "running" },
		});
		await expect(events.iterator.next()).rejects.toThrow(/exited \(code 3/);
		expect(() => adapter.prompt([{ type: "text", text: "again" }])).toThrow();
		await adapter.dispose();
	});
});

describe("createProviderWorker malformed workers", () => {
	test("rejects a worker that does not speak JSON", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("not-json"));
		const events = drain(adapter);
		await expect(events.iterator.next()).rejects.toThrow("protocol fault");
		await adapter.dispose();
	});

	test("rejects a hello with the wrong nonce", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("bad-nonce"));
		const events = drain(adapter);
		await expect(events.iterator.next()).rejects.toThrow("nonce");
		await adapter.dispose();
	});

	test("rejects an incompatible worker api", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("bad-api"));
		const events = drain(adapter);
		await expect(events.iterator.next()).rejects.toThrow("not supported");
		await adapter.dispose();
	});

	test("rejects a malformed event and kills the worker", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("invalid-event"));
		const events = drain(adapter);
		await expect(events.iterator.next()).rejects.toThrow("protocol fault");
		await adapter.dispose();
	});

	test("rejects an oversized frame", async () => {
		const adapter = createProviderWorker({
			...rawWorkerOptions("oversize-after-start"),
			limits: { maxFrameBytes: 1024 },
		});
		const events = drain(adapter);
		await expect(events.iterator.next()).rejects.toThrow(/protocol fault/);
		await adapter.dispose();
	});
});

describe("provider worker selections and queries", () => {
	test("does not acknowledge requested selections without a handler", async () => {
		const adapter = createProviderWorker(
			fixtureOptions({
				env: { ...process.env, FIXTURE_NO_SELECTIONS: "1" },
			}),
		);
		const iterator = adapter
			.start({
				cwd: CWD,
				modelId: "requested-model",
				effortId: "requested-effort",
				modeId: "requested-mode",
				fast: "requested-fast",
			})
			[Symbol.asyncIterator]();
		const first = await iterator.next();
		expect(first.done).toBe(false);
		expect(await adapter.startSelections?.()).toEqual({});
		await adapter.dispose();
	});

	test("passes the models surface and keeps the effort model", async () => {
		const models = (await queryProviderWorker(fixtureOptions(), "models", {
			surface: "terminal",
		})) as {
			models: { efforts?: { model?: string }[] }[];
		};
		expect(models.models[0]?.efforts?.[0]?.model).toBe("terminal");
	});

	test("accepts a legitimate 1667-row history response", async () => {
		const history = (await queryProviderWorker(
			rawWorkerOptions("history-large"),
			"history",
			{ days: 30 },
		)) as unknown[];
		expect(history).toHaveLength(1667);
	});
});

describe("queryProviderWorker", () => {
	test("queries models, quota and history in short-lived workers", async () => {
		const models = (await queryProviderWorker(fixtureOptions(), "models")) as {
			defaultModel?: string;
		};
		expect(models.defaultModel).toBe("fixture-1");
		const quota = await queryProviderWorker(fixtureOptions(), "quota");
		expect(quota).toEqual([{ provider: "fixture", used: 3, limit: 10 }]);
		const history = await queryProviderWorker(fixtureOptions(), "history", {
			days: 7,
			cutoffMs: 123,
		});
		expect(history).toEqual([{ id: "history-1", days: 7, cutoffMs: 123 }]);
	});
});

function rejectionOf(promise: Promise<unknown>): Promise<Error> {
	return promise.then(
		() => {
			throw new Error("expected a rejection");
		},
		(error: unknown) =>
			error instanceof Error ? error : new Error(String(error)),
	);
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitUntilDead(pid: number, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (pidAlive(pid)) {
		if (Date.now() > deadline) {
			throw new Error(`process ${pid} is still running`);
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

async function readPidFile(path: string): Promise<number> {
	const deadline = Date.now() + 5000;
	for (;;) {
		try {
			const { readFileSync } = await import("node:fs");
			const pid = Number(readFileSync(path, "utf8").trim());
			if (pid > 0) return pid;
		} catch {}
		if (Date.now() > deadline) throw new Error("child pid file never appeared");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

describe("createProviderWorker hardening", () => {
	test("times out a worker that never answers hello and reaps it", async () => {
		let spawnedPid: number | undefined;
		const adapter = createProviderWorker({
			...rawWorkerOptions("silent"),
			handshakeTimeoutMs: 50,
			onSpawn: (pid) => {
				spawnedPid = pid;
			},
		});
		const events = drain(adapter);
		await expect(events.iterator.next()).rejects.toThrow(
			/did not answer hello/,
		);
		await adapter.dispose();
		if (spawnedPid !== undefined) await waitUntilDead(spawnedPid);
	});

	test("times out a query that never answers and reaps the worker", async () => {
		let spawnedPid: number | undefined;
		await expect(
			queryProviderWorker(
				{
					...rawWorkerOptions("query-silent"),
					queryTimeoutMs: 50,
					onSpawn: (pid) => {
						spawnedPid = pid;
					},
				},
				"models",
			),
		).rejects.toThrow(/did not answer models/);
		if (spawnedPid !== undefined) await waitUntilDead(spawnedPid);
	});

	test("never includes worker stderr in the failure error", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("stderr-secret-die"));
		const events = drain(adapter);
		const failure = await events.iterator.next().then(
			() => {
				throw new Error("expected the stream to fail");
			},
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toMatch(/exited \(code 3/);
		expect((failure as Error).message).not.toContain("SECRET_TOKEN_XYZ");
		await adapter.dispose();
	});

	test("buffers events sent after hello before start is written", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("early-event"));
		const events = drain(adapter);
		expect(await events.next()).toMatchObject({
			kind: "session",
			session: { harnessSessionId: "raw-1" },
		});
		await adapter.dispose();
	});

	test("rejects events on an unbound discover connection", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("early-event"));
		const failure = await rejectionOf(
			Promise.resolve(adapter.discoverModels?.(CWD)),
		);
		expect(failure.message).toMatch(/before the session was bound/);
		await adapter.dispose();
	});

	test("fails the stream when the worker refuses a prompt", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("prompt-error"));
		const events = drain(adapter);
		expect(await events.next()).toMatchObject({ kind: "session" });
		adapter.prompt([{ type: "text", text: "go" }]);
		const failure = await rejectionOf(
			events.iterator.next() as Promise<unknown>,
		);
		expect(failure.message).toMatch(/prompt boom/);
		await adapter.dispose();
	});

	test("keeps events and the worker when a control request fails", async () => {
		const adapter = createProviderWorker(rawWorkerOptions("mode-error"));
		const events = drain(adapter);
		expect(await events.next()).toMatchObject({ kind: "session" });
		adapter.prompt([{ type: "text", text: "one" }]);
		await events.next();
		await events.next();
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { status: "completed" },
		});
		const modeFailure = await rejectionOf(adapter.setMode("plan"));
		expect(modeFailure.message).toMatch(/mode boom/);
		adapter.prompt([{ type: "text", text: "two" }]);
		await events.next();
		await events.next();
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { id: "turn-2", status: "completed" },
		});
		await adapter.dispose();
	});

	test("discover timeouts reject once and late replies are ignored", async () => {
		const adapter = createProviderWorker({
			...rawWorkerOptions("slow-discover"),
			queryTimeoutMs: 50,
		});
		await expect(adapter.discoverModels?.(CWD)).rejects.toThrow(
			/did not answer discoverModels/,
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await adapter.discoverModels?.(CWD)).toHaveLength(1);
		await adapter.dispose();
	});

	test("worker children die with the worker on dispose", async () => {
		const dir = mkdtempSync(join(tmpdir(), "provider-worker-child-"));
		const pidFile = join(dir, "child.pid");
		const adapter = createProviderWorker(
			fixtureOptions({
				env: { ...process.env, FIXTURE_CHILD_FILE: pidFile },
			}),
		);
		const events = drain(adapter);
		await events.next();
		adapter.prompt([{ type: "text", text: "spawn-child" }]);
		const childPid = await readPidFile(pidFile);
		expect(pidAlive(childPid)).toBe(true);
		await events.next();
		const reply = await events.next();
		if (reply.kind === "item" && reply.item.kind === "agent_message") {
			expect(reply.item.text).toContain("runas:absent");
		}
		await adapter.dispose();
		await waitUntilDead(childPid);
	});

	test("worker children are reaped when the worker dies on its own", async () => {
		const dir = mkdtempSync(join(tmpdir(), "provider-worker-child-"));
		const pidFile = join(dir, "child.pid");
		const adapter = createProviderWorker(
			fixtureOptions({
				env: { ...process.env, FIXTURE_CHILD_FILE: pidFile },
			}),
		);
		const events = drain(adapter);
		await events.next();
		adapter.prompt([{ type: "text", text: "spawn-child-die" }]);
		const childPid = await readPidFile(pidFile);
		expect(await events.next()).toMatchObject({
			kind: "turn",
			turn: { status: "running" },
		});
		await expect(events.iterator.next()).rejects.toThrow(/exited \(code 3/);
		await adapter.dispose();
		await waitUntilDead(childPid);
	});
});

describe("provider worker in a live session", () => {
	test("worker death settles the journaled session as crashed", async () => {
		const harness = "worker-fixture";
		const runtime = createTestRuntime({
			harnesses: new Map([
				[
					harness,
					(options) =>
						createProviderWorker({
							entry: FIXTURE,
							command: "fixture-cli",
							env: { ...process.env },
							cwd: options.cwd,
						}),
				],
			]),
		});
		const { sessionId } = runtime.commands.createSession({
			commandId: randomUUID(),
			scopeId: "workspace-1",
			harness,
			cwd: CWD,
		});
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: [{ type: "text", text: "die" }],
		});
		await waitFor(() =>
			journalEnvelopes(runtime, sessionId).some(
				(envelope) =>
					envelope.event.type === "session" &&
					envelope.event.session.status === "dead",
			),
		);
		const turns = journalEnvelopes(runtime, sessionId).flatMap((envelope) =>
			envelope.event.type === "turn" ? [envelope.event.turn] : [],
		);
		expect(turns.at(-1)).toMatchObject({
			status: "failed",
			error: { kind: "crashed" },
		});
		await runtime.dispose();
	});

	test("cancel before start acknowledgement settles and releases the next prompt", async () => {
		const harness = "worker-delay-start";
		const worker = rawWorkerOptions("delay-start");
		const runtime = createTestRuntime({
			harnesses: new Map([
				[
					harness,
					(options) => createProviderWorker({ ...worker, cwd: options.cwd }),
				],
			]),
		});
		const { sessionId } = runtime.commands.createSession({
			commandId: randomUUID(),
			scopeId: "workspace-1",
			harness,
			cwd: CWD,
		});
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-1",
			content: [{ type: "text", text: "cancel me" }],
		});
		runtime.commands.prompt({
			commandId: randomUUID(),
			sessionId,
			clientId: "client-2",
			content: [{ type: "text", text: "run me" }],
		});
		runtime.live.require(sessionId).cancelTurn();
		await waitFor(() => {
			const turns = journalEnvelopes(runtime, sessionId).flatMap((envelope) =>
				envelope.event.type === "turn" ? [envelope.event.turn] : [],
			);
			return (
				turns.some((turn) => turn.status === "interrupted") &&
				turns.some((turn) => turn.status === "completed")
			);
		});
		const turns = journalEnvelopes(runtime, sessionId).flatMap((envelope) =>
			envelope.event.type === "turn" ? [envelope.event.turn] : [],
		);
		expect(turns.filter((turn) => turn.status === "interrupted")).toHaveLength(
			1,
		);
		expect(turns.filter((turn) => turn.status === "completed")).toHaveLength(1);
		await runtime.dispose();
	});
});
