import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectAndHello } from "../../test/helpers/client.ts";
import type { Pty, PtyOnExit, SpawnOptions } from "../Pty/index.ts";
import type { SessionMeta } from "../protocol/index.ts";
import { Server } from "./Server.ts";

class FakePty implements Pty {
	pid = 0;
	meta: SessionMeta;
	readonly ready: Promise<void>;
	private resolveReady: () => void = () => {};
	private exitCb: PtyOnExit | null = null;

	constructor(meta: SessionMeta) {
		this.meta = meta;
		this.ready = new Promise<void>((resolve) => {
			this.resolveReady = resolve;
		});
	}

	settle(pid: number): void {
		this.pid = pid;
		this.resolveReady();
	}

	exit(): void {
		this.exitCb?.({ code: 1, signal: null });
		this.resolveReady();
	}

	write(): void {}
	resize(cols: number, rows: number): void {
		this.meta = { ...this.meta, cols, rows };
	}
	kill(): void {}
	onData(): void {}
	onExit(cb: PtyOnExit): void {
		this.exitCb = cb;
	}
	pause(): void {}
	resume(): void {}
	dispose(): void {}
	getMasterFd(): number {
		return -1;
	}
}

function socketPath(): string {
	const suffix = `${process.pid}-${randomBytes(4).toString("hex")}`;
	return process.platform === "win32"
		? `\\\\.\\pipe\\pty-daemon-ready-${suffix}`
		: join(tmpdir(), `pty-daemon-ready-${suffix}.sock`);
}

let server: Server | null = null;
let fake: FakePty | null = null;

afterEach(async () => {
	await server?.close();
	server = null;
	fake = null;
});

async function startServer(path: string): Promise<void> {
	server = new Server({
		socketPath: path,
		daemonVersion: "0.0.0-test",
		spawnPty: (opts: SpawnOptions) => {
			fake = new FakePty(opts.meta);
			return fake;
		},
	});
	await server.listen();
}

describe("Server open readiness", () => {
	test("holds open-ok until ready settles, then reports the late pid", async () => {
		const path = socketPath();
		await startServer(path);
		const client = await connectAndHello(path);
		try {
			client.send({
				type: "open",
				id: "s1",
				meta: { shell: "cmd.exe", argv: [], cols: 80, rows: 24 },
			});
			client.send({ type: "list" });
			await client.waitFor((m) => m.type === "list-reply");
			expect(client.messages.some((m) => m.type === "open-ok")).toBe(false);
			fake?.settle(4242);
			const opened = await client.waitFor((m) => m.type === "open-ok", 2_000);
			expect(opened.type === "open-ok" ? opened.pid : 0).toBe(4242);
		} finally {
			await client.close();
		}
	});

	test("reports an error when the shell exits before ready settles", async () => {
		const path = socketPath();
		await startServer(path);
		const client = await connectAndHello(path);
		try {
			client.send({
				type: "open",
				id: "s2",
				meta: { shell: "cmd.exe", argv: [], cols: 80, rows: 24 },
			});
			client.send({ type: "list" });
			await client.waitFor((m) => m.type === "list-reply");
			fake?.exit();
			const reply = await client.waitFor(
				(m) => m.type === "error" && m.id === "s2",
				2_000,
			);
			expect(reply.type === "error" ? reply.code : undefined).toBe("EEXITED");
			expect(
				client.messages.some((m) => m.type === "open-ok" && m.id === "s2"),
			).toBe(false);
		} finally {
			await client.close();
		}
	});
});
