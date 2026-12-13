import { describe, expect, test } from "bun:test";
import { spawn, waitForWindowsPid } from "./Pty.ts";

// node-pty's runtime requires Node (Bun's tty.ReadStream handling is
// incompatible with the master fd setup). The daemon ships running under
// node; integration spawn tests live in test/integration.ts and run via
// `npm run test:integration`. Here we only cover the synchronous validation
// logic that doesn't require spawning a real PTY.

describe("Pty wrapper (validation only — spawn behavior tested under node)", () => {
	test("rejects invalid spawn dims (cols)", () => {
		expect(() =>
			spawn({
				meta: { shell: "/bin/sh", argv: [], cols: 0, rows: 24 },
			}),
		).toThrow(/invalid cols/);
	});

	test("rejects invalid spawn dims (rows)", () => {
		expect(() =>
			spawn({
				meta: { shell: "/bin/sh", argv: [], cols: 80, rows: 0 },
			}),
		).toThrow(/invalid rows/);
	});

	test("rejects non-integer dims", () => {
		expect(() =>
			spawn({
				meta: { shell: "/bin/sh", argv: [], cols: 80.5, rows: 24 },
			}),
		).toThrow(/invalid cols/);
	});
});

describe("waitForWindowsPid", () => {
	test("settles once the pid lands", async () => {
		const term = { pid: 0 };
		const ready = waitForWindowsPid(term, () => false, 1_000, 5);
		term.pid = 4242;
		await ready;
		expect(term.pid).toBe(4242);
	});

	test("settles on early exit without a pid", async () => {
		const term = { pid: 0 };
		let exited = false;
		const ready = waitForWindowsPid(term, () => exited, 1_000, 5);
		exited = true;
		await ready;
		expect(term.pid).toBe(0);
	});

	test("settles on timeout instead of wedging the open", async () => {
		const term = { pid: 0 };
		await waitForWindowsPid(term, () => false, 30, 5);
		expect(term.pid).toBe(0);
	});
});
