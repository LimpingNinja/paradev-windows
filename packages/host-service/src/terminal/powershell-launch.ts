import { parse } from "shell-quote";
import type { WindowsProgram } from "../chat-v3/agentCli.ts";

export interface PosixLaunch {
	env: Record<string, string>;
	argv: string[];
}

const ENV_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;

/**
 * The env prefix and argv of a simple POSIX command line. Null when the text
 * has expansions or operators, which only a POSIX shell can run as written.
 */
export function parsePosixLaunch(text: string): PosixLaunch | null {
	if (/[$`]/.test(text)) return null;
	const tokens = parse(text);
	const words: string[] = [];
	for (const token of tokens) {
		if (typeof token !== "string") return null;
		words.push(token);
	}
	const env: Record<string, string> = {};
	let index = 0;
	for (; index < words.length; index++) {
		const match = ENV_ASSIGNMENT.exec(words[index] ?? "");
		if (!match?.[1]) break;
		env[match[1]] = match[2] ?? "";
	}
	const argv = words.slice(index);
	return argv.length > 0 ? { env, argv } : null;
}

/** Quotes one argument the way CommandLineToArgvW and the C runtime read it back. */
export function quoteWindowsArg(arg: string): string {
	if (arg !== "" && !/[\s"]/.test(arg)) return arg;
	let quoted = '"';
	let backslashes = 0;
	for (const char of arg) {
		if (char === "\\") {
			backslashes++;
			continue;
		}
		if (char === '"') {
			quoted += `${"\\".repeat(backslashes * 2 + 1)}"`;
		} else {
			quoted += `${"\\".repeat(backslashes)}${char}`;
		}
		backslashes = 0;
	}
	return `${quoted}${"\\".repeat(backslashes * 2)}"`;
}

/** PowerShell also ends a single-quoted string at the typographic single quotes. */
export function quotePowerShell(value: string): string {
	return `'${value.replace(/['‘’‚‛]/g, "$&$&")}'`;
}

export const WINDOWS_COMMAND_LINE_LIMIT = 32_000;

/**
 * A script that deletes itself, then runs `program` on this console and waits.
 * .NET's ProcessStartInfo takes the command line as written, which avoids
 * PowerShell 5.1 dropping the `\"` inside native-command arguments. Returns
 * null when the command line is longer than Windows accepts.
 */
export function buildPowerShellLaunchScript({
	scriptPath,
	program,
	args,
	env,
	stdin,
}: {
	scriptPath: string;
	program: WindowsProgram;
	args: string[];
	env: Record<string, string>;
	stdin?: string;
}): string | null {
	const commandLine = [...program.args, ...args].map(quoteWindowsArg).join(" ");
	if (commandLine.length > WINDOWS_COMMAND_LINE_LIMIT) return null;
	const lines = [
		`Remove-Item -LiteralPath ${quotePowerShell(scriptPath)} -Force -ErrorAction SilentlyContinue`,
		"& {",
		"$psi = New-Object System.Diagnostics.ProcessStartInfo",
		`$psi.FileName = ${quotePowerShell(program.file)}`,
		`$psi.Arguments = ${quotePowerShell(commandLine)}`,
		"$psi.UseShellExecute = $false",
		"$psi.WorkingDirectory = (Get-Location).ProviderPath",
		...Object.entries(env).map(
			([key, value]) =>
				`$psi.EnvironmentVariables[${quotePowerShell(key)}] = ${quotePowerShell(value)}`,
		),
	];
	if (stdin !== undefined) lines.push("$psi.RedirectStandardInput = $true");
	lines.push("$p = [System.Diagnostics.Process]::Start($psi)");
	if (stdin !== undefined) {
		lines.push(
			`$bytes = [Text.Encoding]::UTF8.GetBytes(${quotePowerShell(stdin)})`,
			"$p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)",
			"$p.StandardInput.Close()",
		);
	}
	lines.push("$p.WaitForExit()", "$global:LASTEXITCODE = $p.ExitCode", "}");
	return `${lines.join("\n")}\n`;
}

/** Typed into the terminal. Invoke-Expression is not blocked by the Restricted execution policy. */
export function powerShellRunScriptLine(scriptPath: string): string {
	return `Invoke-Expression ([IO.File]::ReadAllText(${quotePowerShell(scriptPath)}))`;
}
