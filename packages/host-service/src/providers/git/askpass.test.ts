import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import {
	posixAskpassScript,
	windowsAskpassScript,
	writeTempAskpass,
} from "./askpass";

const written: string[] = [];
afterEach(() => {
	for (const path of written.splice(0)) unlinkSync(path);
});

describe("askpass scripts", () => {
	it("writes a .cmd on Windows and a .sh elsewhere", async () => {
		const windowsPath = await writeTempAskpass("tok", "win32");
		const posixPath = await writeTempAskpass("tok", "linux");
		written.push(windowsPath, posixPath);
		expect(windowsPath.endsWith(".cmd")).toBe(true);
		expect(readFileSync(windowsPath, "utf8")).toBe(windowsAskpassScript("tok"));
		expect(posixPath.endsWith(".sh")).toBe(true);
		expect(readFileSync(posixPath, "utf8")).toBe(posixAskpassScript("tok"));
	});

	it("builds a cmd script that answers the username and escapes the token", () => {
		const script = windowsAskpassScript("ab%c&d^e|f<g>h(i)");
		expect(script.startsWith("@echo off\r\n")).toBe(true);
		expect(script).toContain(
			'if /i "%PARADEV_ASKPASS_PROMPT:~0,8%"=="Username" (',
		);
		expect(script).toContain("  echo x-access-token\r\n");
		expect(script).toContain("  echo ab%%c^&d^^e^|f^<g^>h^(i^)\r\n");
	});

	it.skipIf(process.platform !== "win32")(
		"prints the username and the token when cmd.exe runs it",
		async () => {
			const token = "ghs_a%b&c";
			const path = await writeTempAskpass(token, "win32");
			written.push(path);
			const ask = (prompt: string) =>
				spawnSync("cmd.exe", ["/d", "/c", path, prompt], {
					encoding: "utf8",
				}).stdout.trim();
			expect(ask("Username for 'https://github.com': ")).toBe("x-access-token");
			expect(ask("Password for 'https://x-access-token@github.com': ")).toBe(
				token,
			);
		},
	);
});
