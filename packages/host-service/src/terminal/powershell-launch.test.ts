import { describe, expect, test } from "bun:test";
import {
	buildPowerShellLaunchScript,
	parsePosixLaunch,
	powerShellRunScriptLine,
	quotePowerShell,
	quoteWindowsArg,
} from "./powershell-launch.ts";

describe("parsePosixLaunch", () => {
	test("splits the env prefix from argv", () => {
		expect(
			parsePosixLaunch("CLAUDE_CONFIG_DIR='C:\\a b' claude '--model' 'haiku'"),
		).toEqual({
			env: { CLAUDE_CONFIG_DIR: "C:\\a b" },
			argv: ["claude", "--model", "haiku"],
		});
	});

	test("refuses text only a POSIX shell can run", () => {
		expect(parsePosixLaunch("cd x && claude")).toBeNull();
		expect(parsePosixLaunch('claude --settings "$HOME/x"')).toBeNull();
		expect(parsePosixLaunch("FOO=1")).toBeNull();
	});
});

describe("quoteWindowsArg", () => {
	test("follows the C runtime rules for quotes and backslashes", () => {
		expect(quoteWindowsArg("plain")).toBe("plain");
		expect(quoteWindowsArg("")).toBe('""');
		expect(quoteWindowsArg("a b")).toBe('"a b"');
		expect(quoteWindowsArg('say "hi"')).toBe('"say \\"hi\\""');
		expect(quoteWindowsArg("C:\\dir with space\\")).toBe(
			'"C:\\dir with space\\\\"',
		);
		expect(quoteWindowsArg('a\\"b')).toBe('"a\\\\\\"b"');
	});
});

describe("quotePowerShell", () => {
	test("doubles straight and typographic single quotes", () => {
		expect(quotePowerShell("it's")).toBe("'it''s'");
		expect(quotePowerShell("it’s")).toBe("'it’’s'");
	});
});

describe("buildPowerShellLaunchScript", () => {
	test("deletes itself first and passes the escaped command line", () => {
		const script = buildPowerShellLaunchScript({
			scriptPath: "C:\\Temp\\launch.ps1",
			program: { file: "C:\\node\\node.exe", args: ["C:\\app\\cli.js"] },
			args: ["--flag", 'he said "hi"'],
			env: { KEY: "v" },
		});
		expect(script?.split("\n")[0]).toBe(
			"Remove-Item -LiteralPath 'C:\\Temp\\launch.ps1' -Force -ErrorAction SilentlyContinue",
		);
		expect(script).toContain(
			'$psi.Arguments = \'C:\\app\\cli.js --flag "he said \\"hi\\""\'',
		);
		expect(script).toContain("$psi.EnvironmentVariables['KEY'] = 'v'");
		expect(script).not.toContain("RedirectStandardInput");
	});

	test("writes stdin prompts as UTF-8 bytes", () => {
		const script = buildPowerShellLaunchScript({
			scriptPath: "C:\\Temp\\launch.ps1",
			program: { file: "agent.exe", args: [] },
			args: [],
			env: {},
			stdin: "héllo\n",
		});
		expect(script).toContain("$psi.RedirectStandardInput = $true");
		expect(script).toContain("[Text.Encoding]::UTF8.GetBytes('héllo\n')");
	});

	test("refuses a command line longer than Windows accepts", () => {
		expect(
			buildPowerShellLaunchScript({
				scriptPath: "x.ps1",
				program: { file: "agent.exe", args: [] },
				args: ["a".repeat(40_000)],
				env: {},
			}),
		).toBeNull();
	});

	test("types a line that reads the script without running a file", () => {
		expect(powerShellRunScriptLine("C:\\Temp\\it's.ps1")).toBe(
			"Invoke-Expression ([IO.File]::ReadAllText('C:\\Temp\\it''s.ps1'))",
		);
	});
});
