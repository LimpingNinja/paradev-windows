// Windows terminal path end to end: named pipe IPC, ConPTY spawn, the late
// ConPTY pid reported by open-ok, I/O, and tree kill on close.

import { strict as assert } from "node:assert";
import { after, before, describe, test } from "node:test";
import { Server } from "../src/Server/index.ts";
import {
	accumulatedOutputAsString,
	connectAndHello,
} from "./helpers/client.ts";

const isWindows = process.platform === "win32";
const pipePath = `\\\\.\\pipe\\pty-daemon-conpty-${process.pid}`;
let server: Server;

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitForPidDeath(pid: number, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (isPidAlive(pid) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

describe("Windows ConPTY sessions", { skip: !isWindows }, () => {
	before(async () => {
		server = new Server({ socketPath: pipePath, daemonVersion: "0.0.0-win" });
		await server.listen();
	});

	after(async () => {
		await server?.close();
	});

	test("open reports the shell pid, echoes input, and close kills it", async (t) => {
		const c = await connectAndHello(pipePath);
		t.after(() => c.close());
		const id = "win-session";
		c.send({
			type: "open",
			id,
			meta: {
				shell: "powershell.exe",
				argv: ["-NoLogo", "-NoProfile"],
				cols: 80,
				rows: 24,
			},
		});
		const opened = await c.waitFor(
			(m) => (m.type === "open-ok" || m.type === "error") && m.id === id,
			4000,
		);
		assert.equal(opened.type, "open-ok");
		const pid = opened.type === "open-ok" ? opened.pid : 0;
		assert.ok(pid > 0, `expected a shell pid, got ${pid}`);
		assert.equal(isPidAlive(pid), true);

		c.send({ type: "subscribe", id, replay: true });
		c.send(
			{ type: "input", id },
			Buffer.from("Write-Output ('win' + '-marker')\r"),
		);
		await c.waitFor(
			() => accumulatedOutputAsString(c, id).includes("win-marker"),
			4000,
		);

		c.send({ type: "close", id, signal: "SIGKILL" });
		await c.waitFor((m) => m.type === "closed" && m.id === id, 4000);
		await waitForPidDeath(pid, 4000);
		assert.equal(isPidAlive(pid), false);
	});
});
