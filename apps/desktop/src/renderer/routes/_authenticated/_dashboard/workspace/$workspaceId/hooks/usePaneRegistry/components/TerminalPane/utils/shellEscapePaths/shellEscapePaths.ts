import { PLATFORM } from "renderer/hotkeys/registry";
import type { Platform } from "renderer/hotkeys/types";
import { quote } from "shell-quote";

export type TerminalShellKind = "posix" | "powershell" | "cmd";

const SAFE_WINDOWS_PATH = /^[\w\-.\\/:]+$/;

function quotePowerShell(path: string): string {
	if (SAFE_WINDOWS_PATH.test(path)) return path;
	return `'${path.replace(/['‘’‚‛]/g, "$&$&")}'`;
}

function quoteCmd(path: string): string {
	if (SAFE_WINDOWS_PATH.test(path)) return path;
	return `"${path.replace(/"/g, '""')}"`;
}

// Older hosts omit the shell kind. Windows defaults to cmd, and remote POSIX uploads use absolute paths.
export function resolveTerminalShellKind(
	paths: string[],
	platform: Platform = PLATFORM,
): TerminalShellKind {
	if (platform !== "windows") return "posix";
	return paths.length > 0 && paths.every((path) => path.startsWith("/"))
		? "posix"
		: "cmd";
}

export function shellEscapePaths(
	paths: string[],
	shellKind: TerminalShellKind = resolveTerminalShellKind(paths),
): string {
	switch (shellKind) {
		case "powershell":
			return paths.map(quotePowerShell).join(" ");
		case "cmd":
			return paths.map(quoteCmd).join(" ");
		case "posix":
			return quote(paths);
	}
}
