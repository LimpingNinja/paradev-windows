import { describe, expect, test } from "bun:test";
import {
	createWindowsRegistryPathReader,
	expandWindowsEnvVars,
	mergeWindowsPath,
	parseRegistryPathOutput,
	setWindowsPath,
} from "./windows-registry-path";

const env = {
	SystemRoot: "C:\\Windows",
	USERPROFILE: "C:\\Users\\José",
	LOCALAPPDATA: "C:\\Users\\José\\AppData\\Local",
};

describe("expandWindowsEnvVars", () => {
	test("expands variables case-insensitively and keeps unknown ones", () => {
		expect(expandWindowsEnvVars("%systemroot%\\System32", env)).toBe(
			"C:\\Windows\\System32",
		);
		expect(expandWindowsEnvVars("%NOPE%\\bin", env)).toBe("%NOPE%\\bin");
	});
});

describe("parseRegistryPathOutput", () => {
	test("returns machine entries then user entries, expanded", () => {
		const stdout =
			"%SystemRoot%\\system32;C:\\Program Files\\Git\\cmd;\r\n%LOCALAPPDATA%\\Microsoft\\WinGet\\Links;%USERPROFILE%\\scoop\\shims;%MISSING%\\x\r\n";
		expect(parseRegistryPathOutput(stdout, env)).toEqual([
			"C:\\Windows\\system32",
			"C:\\Program Files\\Git\\cmd",
			"C:\\Users\\José\\AppData\\Local\\Microsoft\\WinGet\\Links",
			"C:\\Users\\José\\scoop\\shims",
		]);
	});

	test("handles a missing user Path", () => {
		expect(parseRegistryPathOutput("C:\\a", env)).toEqual(["C:\\a"]);
	});
});

describe("mergeWindowsPath", () => {
	test("appends only new entries, ignoring case and trailing slashes", () => {
		expect(
			mergeWindowsPath("C:\\Windows\\System32;C:\\tools\\", [
				"c:\\windows\\system32",
				"C:/tools",
				"C:\\new",
			]),
		).toBe("C:\\Windows\\System32;C:\\tools\\;C:\\new");
	});
});

describe("setWindowsPath", () => {
	test("keeps the existing key and drops case variants", () => {
		const target: Record<string, string | undefined> = {
			Path: "a",
			PATH: "b",
		};
		setWindowsPath(target, "c");
		expect(target).toEqual({ Path: "c" });
	});
});

describe("createWindowsRegistryPathReader", () => {
	test("caches within the TTL and refreshes on demand", async () => {
		let calls = 0;
		let time = 0;
		const reader = createWindowsRegistryPathReader({
			runner: async () => {
				calls++;
				return `C:\\v${calls}`;
			},
			env,
			now: () => time,
			ttlMs: 100,
		});

		expect(await reader.read()).toEqual(["C:\\v1"]);
		time = 50;
		expect(await reader.read()).toEqual(["C:\\v1"]);
		expect(await reader.read({ forceRefresh: true })).toEqual(["C:\\v2"]);
		time = 200;
		expect(await reader.read()).toEqual(["C:\\v3"]);
	});

	test("falls back to the last value when the runner fails", async () => {
		let fail = false;
		const reader = createWindowsRegistryPathReader({
			runner: async () => {
				if (fail) throw new Error("boom");
				return "C:\\a";
			},
			env,
		});
		expect(await reader.read()).toEqual(["C:\\a"]);
		fail = true;
		expect(await reader.read({ forceRefresh: true })).toEqual(["C:\\a"]);
	});
});
