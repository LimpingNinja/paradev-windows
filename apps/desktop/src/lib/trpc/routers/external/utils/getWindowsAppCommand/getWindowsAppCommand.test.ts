import { describe, expect, test } from "bun:test";
import {
	cmdScriptCommand,
	findWindowsExecutable,
	getWindowsAppCommand,
	type WindowsLookup,
} from "./getWindowsAppCommand";

const LOCAL = "C:\\Users\\me\\AppData\\Local";
const PF = "C:\\Program Files";
const TARGET = "C:\\repo\\my app";

function lookup({
	files = [],
	dirs = {},
	directories = [TARGET],
	path = "",
}: {
	files?: string[];
	dirs?: Record<string, string[]>;
	directories?: string[];
	path?: string;
}): WindowsLookup {
	const lower = (p: string) => p.toLowerCase();
	const fileSet = new Set(files.map(lower));
	return {
		env: {
			LOCALAPPDATA: LOCAL,
			ProgramFiles: PF,
			Path: path,
			PATHEXT: ".COM;.EXE;.BAT;.CMD",
			ComSpec: "C:\\Windows\\system32\\cmd.exe",
		},
		fileExists: (p) => fileSet.has(lower(p)),
		isDirectory: (p) => directories.includes(p),
		listDir: (p) => dirs[p] ?? [],
	};
}

const direct = (command: string, target = TARGET) => ({
	command,
	args: [target],
	detached: true,
	windowsHide: true,
});

describe("getWindowsAppCommand", () => {
	test("finds the per-user VS Code install before the CLI shim", () => {
		const result = getWindowsAppCommand(
			"vscode",
			TARGET,
			lookup({
				files: [
					`${LOCAL}\\Programs\\Microsoft VS Code\\Code.exe`,
					`${LOCAL}\\Programs\\Microsoft VS Code\\bin\\code.cmd`,
				],
				path: `${LOCAL}\\Programs\\Microsoft VS Code\\bin`,
			}),
		);
		expect(result?.[0]).toEqual(
			direct(`${LOCAL}\\Programs\\Microsoft VS Code\\Code.exe`),
		);
		expect(result?.[1]?.command).toBe("C:\\Windows\\system32\\cmd.exe");
	});

	test("falls back to the system-wide Cursor install", () => {
		const result = getWindowsAppCommand(
			"cursor",
			TARGET,
			lookup({ files: [`${PF}\\cursor\\Cursor.exe`] }),
		);
		expect(result).toEqual([direct(`${PF}\\cursor\\Cursor.exe`)]);
	});

	test("returns an empty list when an editor is not installed", () => {
		expect(getWindowsAppCommand("zed", TARGET, lookup({}))).toEqual([]);
	});

	test("returns null for macOS-only apps", () => {
		expect(getWindowsAppCommand("xcode", TARGET, lookup({}))).toBeNull();
		expect(getWindowsAppCommand("finder", TARGET, lookup({}))).toBeNull();
	});

	test("prefers the newest versioned JetBrains install, then Toolbox scripts", () => {
		const jetbrainsDir = `${PF}\\JetBrains`;
		const result = getWindowsAppCommand(
			"intellij",
			TARGET,
			lookup({
				dirs: {
					[jetbrainsDir]: [
						"IntelliJ IDEA 2023.3",
						"IntelliJ IDEA 2024.2.1",
						"PyCharm 2024.1",
					],
				},
				files: [
					`${jetbrainsDir}\\IntelliJ IDEA 2023.3\\bin\\idea64.exe`,
					`${jetbrainsDir}\\IntelliJ IDEA 2024.2.1\\bin\\idea64.exe`,
					`${LOCAL}\\JetBrains\\Toolbox\\scripts\\idea.cmd`,
				],
			}),
		);
		expect(result).toHaveLength(3);
		expect(result?.[0]).toEqual(
			direct(`${jetbrainsDir}\\IntelliJ IDEA 2024.2.1\\bin\\idea64.exe`),
		);
		expect(result?.[1]).toEqual(
			direct(`${jetbrainsDir}\\IntelliJ IDEA 2023.3\\bin\\idea64.exe`),
		);
		expect(result?.[2]?.args[3]).toContain("idea.cmd");
	});

	test("opens a terminal in the file's folder with Windows Terminal, then PowerShell", () => {
		const result = getWindowsAppCommand(
			"terminal",
			"C:\\it's here\\file.ts",
			lookup({ directories: [] }),
		);
		expect(result).toEqual([
			{ command: "wt.exe", args: ["-d", "C:\\it's here"], detached: true },
			{
				command: "powershell.exe",
				args: ["-NoExit"],
				cwd: "C:\\it's here",
				detached: true,
			},
		]);
	});
});

describe("findWindowsExecutable", () => {
	test("walks PATH in PATHEXT order and skips missing entries", () => {
		const env = lookup({
			files: ["C:\\b\\tool.cmd", "C:\\b\\tool.exe"],
			path: ";C:\\a;C:\\b",
		});
		expect(findWindowsExecutable("tool", env)).toBe("C:\\b\\tool.exe");
		expect(findWindowsExecutable("other", env)).toBeNull();
	});
});

describe("cmdScriptCommand", () => {
	test("quotes and caret-escapes the script and its arguments", () => {
		const result = cmdScriptCommand(
			"C:\\Tool Box\\idea.cmd",
			["C:\\a&b %PATH%\\"],
			{},
		);
		expect(result).toEqual({
			command: "cmd.exe",
			args: [
				"/d",
				"/s",
				"/c",
				'"C:\\Tool^ Box\\idea.cmd ^"C:\\a^&b^ ^%PATH^%\\\\^""',
			],
			detached: true,
			windowsHide: true,
			windowsVerbatimArguments: true,
		});
	});
});
