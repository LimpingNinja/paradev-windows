import { describe, expect, it } from "bun:test";
import { spawnAcpTransport } from "./rpcClient";

const AGENT_WITH_CHILD = `
const { spawn } = require("node:child_process");
const descendant = spawn(
	process.execPath,
	["-e", "setInterval(() => {}, 1000)"],
	{
		stdio: "ignore",
		detached: process.platform === "win32",
		windowsHide: true,
	},
);
descendant.unref();
process.stdout.write(JSON.stringify({ descendantPid: descendant.pid }) + "\\n");
process.stdin.on("end", () => {});
process.stdin.resume();
setInterval(() => {}, 1000);
`;

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitUntil(condition: () => boolean): Promise<boolean> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (condition()) return true;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	return condition();
}

describe("spawnAcpTransport", () => {
	it("force-kills the processes the agent started when it ignores EOF", async () => {
		let descendantPid: number | undefined;
		let resolveDescendant: (() => void) | undefined;
		const descendantReady = new Promise<void>((resolve) => {
			resolveDescendant = resolve;
		});
		const transport = spawnAcpTransport(
			{
				command: process.execPath,
				args: ["-e", AGENT_WITH_CHILD],
				closeGraceMs: 0,
			},
			{
				onLine: (line) => {
					descendantPid = (JSON.parse(line) as { descendantPid: number })
						.descendantPid;
					resolveDescendant?.();
				},
				onStderr: () => undefined,
				onExit: () => undefined,
			},
		);

		try {
			await descendantReady;
			expect(descendantPid).toBeDefined();
			expect(alive(descendantPid as number)).toBe(true);

			await transport.close();

			expect(await waitUntil(() => !alive(descendantPid as number))).toBe(true);
		} finally {
			await transport.close();
			if (descendantPid !== undefined && alive(descendantPid)) {
				process.kill(descendantPid, "SIGKILL");
			}
		}
	});

	it("reports a command that cannot start as an exit", async () => {
		const stderr: string[] = [];
		const exited = new Promise<void>((resolve) => {
			spawnAcpTransport(
				{ command: "/nonexistent/acp-agent" },
				{
					onLine: () => undefined,
					onStderr: (chunk) => stderr.push(chunk),
					onExit: () => resolve(),
				},
			);
		});

		await exited;

		expect(stderr.join("")).toContain("ENOENT");
	});
});
