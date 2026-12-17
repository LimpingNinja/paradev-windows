import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdapterEvent } from "../harness/types";
import { createProviderWorker, queryProviderWorker } from "./proxy";

const FIXTURE = fileURLToPath(
	new URL("./fixtures/echoWorker.ts", import.meta.url),
);

function findNode(): string | null {
	const bun = (
		globalThis as { Bun?: { which: (command: string) => string | null } }
	).Bun;
	return bun?.which("node") ?? null;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function readPidFile(path: string): Promise<number> {
	const deadline = Date.now() + 4000;
	for (;;) {
		try {
			const pid = Number(readFileSync(path, "utf8").trim());
			if (pid > 0) return pid;
		} catch {}
		if (Date.now() > deadline) throw new Error("child pid file never appeared");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

async function waitUntilDead(pid: number): Promise<void> {
	const deadline = Date.now() + 5000;
	while (alive(pid)) {
		if (Date.now() > deadline)
			throw new Error(`worker ${pid} is still running`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

async function buildFixture(): Promise<{ entry: string; dir: string }> {
	const dir = mkdtempSync(join(tmpdir(), "provider-worker-packaged-"));
	const result = await Bun.build({
		entrypoints: [FIXTURE],
		outdir: dir,
		target: "node",
		format: "esm",
	});
	if (!result.success) {
		for (const log of result.logs) console.warn(log);
		throw new Error("fixture build failed");
	}
	const output = result.outputs[0];
	if (!output) throw new Error("fixture build produced no output");
	return { entry: output.path, dir };
}

const nodePath = findNode();

describe.skipIf(!nodePath)("packaged provider worker", () => {
	test("bundles without monorepo imports and runs under node outside the repo", async () => {
		const { entry, dir } = await buildFixture();
		const bundle = readFileSync(entry, "utf8");
		expect(bundle).not.toContain("@superset/");
		expect(bundle).not.toContain("bun:");

		let spawnedPid: number | undefined;
		const adapter = createProviderWorker({
			entry,
			runtime: nodePath as string,
			command: "fixture-cli",
			env: { ...process.env },
			cwd: dir,
			onSpawn: (pid) => {
				spawnedPid = pid;
			},
		});
		const iterator = adapter.start({ cwd: dir })[Symbol.asyncIterator]();
		const next = async (): Promise<AdapterEvent> => {
			const result = await iterator.next();
			if (result.done) throw new Error("event stream ended early");
			return result.value;
		};

		expect(await next()).toMatchObject({
			kind: "session",
			session: { harnessSessionId: "fixture-native-1" },
		});
		adapter.prompt([{ type: "text", text: "packaged" }]);
		expect(await next()).toMatchObject({
			kind: "turn",
			turn: { status: "running" },
		});
		const reply = await next();
		if (reply.kind === "item" && reply.item.kind === "agent_message") {
			expect(reply.item.text).toContain("PACKAGED");
		} else {
			throw new Error("expected an agent message");
		}
		expect(await next()).toMatchObject({
			kind: "turn",
			turn: { status: "completed" },
		});

		adapter.prompt([{ type: "text", text: "hang" }]);
		expect(await next()).toMatchObject({
			kind: "turn",
			turn: { status: "running" },
		});
		adapter.cancelTurn();
		expect(await next()).toMatchObject({
			kind: "turn",
			turn: { status: "interrupted" },
		});

		await adapter.dispose();
		expect((await iterator.next()).done).toBe(true);
		if (spawnedPid !== undefined) await waitUntilDead(spawnedPid);
	});

	test("reaps vendor children when the packaged worker dies under node", async () => {
		const { entry, dir } = await buildFixture();
		const pidFile = join(dir, "child.pid");
		const adapter = createProviderWorker({
			entry,
			runtime: nodePath as string,
			command: "fixture-cli",
			env: { ...process.env, FIXTURE_CHILD_FILE: pidFile },
			cwd: dir,
		});
		const iterator = adapter.start({ cwd: dir })[Symbol.asyncIterator]();
		const first = await iterator.next();
		expect(first.done).toBe(false);
		adapter.prompt([{ type: "text", text: "spawn-child-die" }]);
		const childPid = await readPidFile(pidFile);
		let settled: unknown = null;
		for (
			let attempt = 0;
			attempt < 3 && !(settled instanceof Error);
			attempt++
		) {
			settled = await iterator.next().then(
				() => null,
				(error: unknown) => error,
			);
		}
		expect(settled).toBeInstanceOf(Error);
		expect((settled as Error).message).toMatch(/exited \(code 3/);
		await adapter.dispose();
		await waitUntilDead(childPid);
	});

	test("queries the packaged worker under node", async () => {
		const { entry, dir } = await buildFixture();
		const models = (await queryProviderWorker(
			{
				entry,
				runtime: nodePath as string,
				command: "fixture-cli",
				env: { ...process.env },
				cwd: dir,
			},
			"models",
		)) as { defaultModel?: string };
		expect(models.defaultModel).toBe("fixture-1");
	});
});
