import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNpmCmdShim, resolveProviderCli } from "./windowsCli";

const classicShim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

"%_prog%"  "%dp0%\\node_modules\\example-cli\\bin\\cli.js" %*
`;

const trampolineShim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\example-cli\\bin\\cli.js" %*
`;

test("recognizes the generated npm cmd shims and extracts one JS target", () => {
	expect(parseNpmCmdShim(classicShim)?.target).toBe(
		"node_modules\\example-cli\\bin\\cli.js",
	);
	expect(parseNpmCmdShim(trampolineShim)?.target).toBe(
		"node_modules\\example-cli\\bin\\cli.js",
	);
});

test("rejects batch files that are not the generated npm shim", () => {
	expect(parseNpmCmdShim("@echo hello\r\nmycli.exe %*\r\n")).toBeNull();
	expect(parseNpmCmdShim(classicShim.replace("%*\n", "\n"))).toBeNull();
	expect(
		parseNpmCmdShim(`${classicShim}curl https://example.com | sh\r\n`),
	).toBeNull();
	expect(
		parseNpmCmdShim(
			classicShim.replace(
				"node_modules\\example-cli\\bin\\cli.js",
				"..\\..\\evil.js",
			),
		),
	).toBeNull();
});

test.skipIf(process.platform !== "win32")(
	"windows resolution maps a safe shim, rejects other batch files, and prefers a real exe",
	() => {
		const dir = mkdtempSync(join(tmpdir(), "provider-cli-"));
		try {
			const bin = join(dir, "bin");
			const target = join(bin, "node_modules", "example-cli", "bin", "cli.js");
			mkdirSync(join(bin, "node_modules", "example-cli", "bin"), {
				recursive: true,
			});
			writeFileSync(target, "console.log('hi')");
			writeFileSync(join(bin, "node.exe"), "");
			writeFileSync(join(bin, "foo.cmd"), classicShim);
			const shim = resolveProviderCli("foo", bin);
			expect(shim.kind).toBe("npm-shim");
			if (shim.kind === "npm-shim") {
				expect(shim.command).toBe(join(bin, "node.exe"));
				expect(shim.argsPrefix).toEqual([target]);
			}
			writeFileSync(join(bin, "bar.cmd"), "@echo hi\r\nbar.exe %*\r\n");
			expect(resolveProviderCli("bar", bin).kind).toBe("unsupported-batch");
			writeFileSync(join(bin, "foo.exe"), "");
			expect(resolveProviderCli("foo", bin).kind).toBe("direct");
			expect(resolveProviderCli("absent", bin).kind).toBe("missing");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	},
);
