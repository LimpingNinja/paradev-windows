import { describe, expect, test } from "bun:test";
import { ptySpawnArgs } from "./pty-args.ts";

describe("ptySpawnArgs", () => {
	test("passes a cmd /s /c command through verbatim", () => {
		expect(
			ptySpawnArgs(
				"C:\\Windows\\system32\\cmd.exe",
				["/d", "/s", "/c", 'set "A=b c" && echo %A%'],
				"win32",
			),
		).toBe('/d /s /c "set "A=b c" && echo %A%"');
	});

	test("leaves other shells and platforms as argv", () => {
		const argv = ["/d", "/s", "/c", "echo hi"];
		expect(ptySpawnArgs("powershell.exe", ["-Command", "x"], "win32")).toEqual([
			"-Command",
			"x",
		]);
		expect(ptySpawnArgs("cmd.exe", argv, "linux")).toBe(argv);
		expect(ptySpawnArgs("cmd.exe", ["/k"], "win32")).toEqual(["/k"]);
	});
});
