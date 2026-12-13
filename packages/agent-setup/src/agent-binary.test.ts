import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	agentLaunchCommand,
	isWrapperBinDir,
	meetsMinVersion,
	resolveAgentBinary,
} from "./agent-binary";
import { managedAgentBinaryPath } from "./managed-agent-binaries";
import { getBinDir } from "./paths";

const HOME = "/home/u";

function resolve(
	executables: string[],
	pathValue: string,
	platform: NodeJS.Platform = "darwin",
) {
	return resolveAgentBinary("claude", pathValue, {
		platform,
		homeDir: HOME,
		isExecutable: (file) => executables.includes(file),
	});
}

describe("resolveAgentBinary", () => {
	test("skips every wrapper dir, then takes the user's own install", () => {
		const platform = process.platform;
		const binary = platform === "win32" ? "claude.exe" : "claude";
		const wrapperDirs = [
			getBinDir(),
			`${HOME}/.paradev/bin`,
			`${HOME}/.paradev-dev/bin`,
			`${HOME}/.superset/bin`,
			`${HOME}/.superset-canary/bin`,
		];
		const realDir = "/opt/homebrew/bin";
		const executable = path.join(realDir, binary);
		expect(
			resolve(
				[
					...wrapperDirs.map((dir) => path.join(dir, binary)),
					executable,
				],
				[...wrapperDirs, realDir].join(path.delimiter),
				platform,
			),
		).toEqual({ path: executable, source: "path" });
		expect(isWrapperBinDir(`${HOME}/projects/bin`, HOME)).toBe(false);
	});

	test("falls back to the copy the app installed", () => {
		const managed = managedAgentBinaryPath("claude");
		expect(resolve([managed], "/usr/bin:/bin")).toEqual({
			path: managed,
			source: "paradev",
		});
		expect(resolve([], "/usr/bin:/bin")).toBeNull();
	});

	test("finds claude.exe on Windows", () => {
		const dir = "C:\\Users\\u\\.local\\bin";
		const exe = path.join(dir, "claude.exe");
		expect(resolve([exe], `C:\\Windows;${dir}`, "win32")).toEqual({
			path: exe,
			source: "path",
		});
	});

	test("resolves a quoted Windows PATH directory with spaces", () => {
		const dir = "C:\\Program Files\\Muse";
		const exe = path.join(dir, "muse.exe");
		expect(
			resolveAgentBinary("muse", `C:\\Windows;"${dir}"`, {
				platform: "win32",
				isExecutable: (file) => file === exe,
			}),
		).toEqual({ path: exe, source: "path" });
	});

	test("matches wrapper dirs case-insensitively on Windows", () => {
		const home = path.resolve("/home/u");
		const wrapperDir = path.join(home.toUpperCase(), ".paradev", "bin");
		expect(isWrapperBinDir(wrapperDir, home, "win32")).toBe(true);
		expect(isWrapperBinDir(wrapperDir, home, "darwin")).toBe(false);
	});

	test("finds npm .cmd shims on Windows only when the caller allows them", () => {
		const dir = "C:\\Users\\u\\AppData\\Roaming\\npm";
		const shim = path.join(dir, "claude.cmd");
		const pathValue = `C:\\Windows;${dir}`;
		expect(resolve([shim], pathValue, "win32")).toBeNull();
		expect(
			resolveAgentBinary("claude", pathValue, {
				platform: "win32",
				homeDir: HOME,
				isExecutable: (file) => file === shim,
				shellShims: true,
			}),
		).toEqual({ path: shim, source: "path", batchShim: true });
	});

	test.skipIf(process.platform !== "win32")(
		"launches a .cmd shim through cmd.exe with quoted spaces",
		() => {
			const root = mkdtempSync(path.join(tmpdir(), "agent-shim-"));
			try {
				const shim = path.join(root, "agent shim.cmd");
				writeFileSync(shim, "@echo off\r\necho [%~1]\r\n");
				const launch = agentLaunchCommand(
					{ path: shim, source: "path", batchShim: true },
					["hello world"],
				);
				const result = spawnSync(launch.command, launch.args, {
					encoding: "utf8",
					windowsVerbatimArguments: launch.windowsVerbatimArguments,
				});
				expect(result.stdout.trim()).toBe("[hello world]");
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
	);
});

describe("meetsMinVersion", () => {
	test("compares major, minor and patch, and lets an unreadable version through", () => {
		expect(meetsMinVersion("2.1.322", "2.1.226")).toBe(true);
		expect(meetsMinVersion("2.1.9", "2.1.226")).toBe(false);
		expect(meetsMinVersion("0.160.0", "0.160.0")).toBe(true);
		expect(meetsMinVersion("1.0.0-beta.1", "0.160.0")).toBe(true);
		expect(meetsMinVersion("dev", "2.1.226")).toBe(true);
	});
});
