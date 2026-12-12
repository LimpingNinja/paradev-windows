/**
 * Shell launch configuration for v2 terminals.
 *
 * Behavioral reference: packages/agent-setup/src/shell-wrappers.ts
 *
 * Upstream patterns:
 * - VS Code: ZDOTDIR for zsh, --init-file for bash, --init-command for fish
 * - Kitty: KITTY_ORIG_ZDOTDIR for zsh, ENV for bash, XDG_DATA_DIRS for fish
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { SHELL_EXIT_MARKER_SCRIPT } from "@superset/shared/shell-exit-marker";
import { quotePowerShell } from "./powershell-launch.ts";
import {
	getNativeWindowsShell,
	type ResolveConfiguredShellOptions,
	resolveConfiguredShell,
} from "./user-shell.ts";

/** Does not default to /bin/zsh — falls back to /bin/sh (POSIX-guaranteed). */
export function resolveLaunchShell(
	baseEnv: Record<string, string>,
	options?: ResolveConfiguredShellOptions,
): string {
	return resolveConfiguredShell(baseEnv, options);
}

export function getSupersetShellPaths(supersetHomeDir: string): {
	BIN_DIR: string;
	ZSH_DIR: string;
	BASH_DIR: string;
} {
	return {
		BIN_DIR: path.join(supersetHomeDir, "bin"),
		ZSH_DIR: path.join(supersetHomeDir, "zsh"),
		BASH_DIR: path.join(supersetHomeDir, "bash"),
	};
}

function getShellName(shell: string): string {
	return path.basename(shell);
}

const SHELL_READY_MARKER_SCRIPT = "\\033]133;A\\007";

function fileContainsShellReadyMarker(filePath: string): boolean {
	try {
		return readFileSync(filePath, "utf8").includes(SHELL_READY_MARKER_SCRIPT);
	} catch {
		return false;
	}
}

/**
 * Matches desktop shell-wrappers.ts fish init: idempotent PATH prepend +
 * OSC 133;A prompt marker (FinalTerm standard) for shell readiness.
 *
 * Protocol ref: https://gitlab.freedesktop.org/Per_Bothner/specifications/blob/master/proposals/semantic-prompts.md
 */
function buildFishInitCommand(binDir: string): string {
	const escaped = binDir
		.replaceAll("\\", "\\\\")
		.replaceAll('"', '\\"')
		.replaceAll("$", "\\$");
	return [
		`set -l _superset_bin "${escaped}"`,
		`contains -- "$_superset_bin" $PATH`,
		`or set -gx PATH "$_superset_bin" $PATH`,
		`function _superset_prompt_mark --on-event fish_prompt`,
		`printf '\\033]133;A\\007'`,
		`end`,
		`function _superset_exit_mark --on-event fish_exit`,
		`isatty stdout; and printf '${SHELL_EXIT_MARKER_SCRIPT}'`,
		`end`,
	].join("; ");
}

export interface ShellBootstrapParams {
	shell: string;
	baseEnv: Record<string, string>;
	supersetHomeDir: string;
}

/**
 * Private bootstrap env for shell startup redirection.
 * Only zsh needs env vars (ZDOTDIR). Bash/fish use args only.
 */
export function getShellBootstrapEnv(
	params: ShellBootstrapParams,
): Record<string, string> {
	const { shell, baseEnv, supersetHomeDir } = params;
	const shellName = getShellName(shell);
	const paths = getSupersetShellPaths(supersetHomeDir);

	if (shellName === "zsh") {
		const zshrc = path.join(paths.ZSH_DIR, ".zshrc");
		if (existsSync(zshrc)) {
			return {
				SUPERSET_ORIG_ZDOTDIR: baseEnv.ZDOTDIR || baseEnv.HOME || homedir(),
				ZDOTDIR: paths.ZSH_DIR,
			};
		}
	}

	return {};
}

export interface ShellLaunchParams {
	shell: string;
	supersetHomeDir: string;
	platform?: NodeJS.Platform;
}

function usesPowerShellLaunch(
	shell: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	return platform === "win32" && getNativeWindowsShell(shell) === "powershell";
}

/**
 * Interactive PowerShell: the user's profile loads, then this puts BIN_DIR
 * first on PATH and wraps their prompt to print OSC 133;A. The script holds
 * no `"`, because node-pty escapes those in a way PowerShell 5.1 misreads.
 */
function buildPowerShellLaunchArgs(binDir: string): string[] {
	const bin = quotePowerShell(binDir);
	return [
		"-NoLogo",
		"-NoExit",
		"-Command",
		[
			`if (-not (($env:Path -split ';') -contains ${bin})) { $env:Path = ${bin} + ';' + $env:Path }`,
			"$global:__supersetPrompt = $function:prompt",
			"function global:prompt { [Console]::Write([char]27 + ']133;A' + [char]7); & $global:__supersetPrompt }",
		].join("; "),
	];
}

/**
 * Whether this exact launch configuration installs Superset's prompt marker.
 *
 * Shell name alone is not enough: stale or missing wrapper files mean zsh and
 * bash never emit OSC 133;A. Callers use this capability check to decide
 * whether automation can safely wait for the first prompt without risking an
 * indefinite stall on an unwrapped shell.
 */
export function shellLaunchExpectsReadyMarker(
	params: ShellLaunchParams,
): boolean {
	const { shell, supersetHomeDir } = params;
	const shellName = getShellName(shell);
	const paths = getSupersetShellPaths(supersetHomeDir);

	if (shellName === "zsh") {
		return (
			existsSync(path.join(paths.ZSH_DIR, ".zshrc")) &&
			fileContainsShellReadyMarker(path.join(paths.ZSH_DIR, ".zlogin"))
		);
	}

	if (shellName === "bash") {
		return fileContainsShellReadyMarker(path.join(paths.BASH_DIR, "rcfile"));
	}

	// Fish and Windows PowerShell receive the marker hook in their launch
	// args, so they do not depend on wrapper files on disk.
	return shellName === "fish" || usesPowerShellLaunch(shell, params.platform);
}

export function getShellLaunchArgs(params: ShellLaunchParams): string[] {
	const { shell, supersetHomeDir } = params;
	const shellName = getShellName(shell);
	const paths = getSupersetShellPaths(supersetHomeDir);

	if (usesPowerShellLaunch(shell, params.platform)) {
		return buildPowerShellLaunchArgs(paths.BIN_DIR);
	}

	// Windows shells take no POSIX login flags. cmd.exe loads its profile
	// itself; passing `-l` (or `-lc`) makes it exit.
	if (getNativeWindowsShell(shell)) return [];

	if (shellName === "zsh") {
		return ["-l"];
	}

	if (shellName === "bash") {
		const rcfile = path.join(paths.BASH_DIR, "rcfile");
		if (existsSync(rcfile)) {
			// A POSIX bash (Git Bash/MSYS) reads this path itself; forward
			// slashes survive MSYS path translation, backslashes do not.
			return [
				"--rcfile",
				process.platform === "win32" ? rcfile.replaceAll("\\", "/") : rcfile,
			];
		}
		return ["-l"];
	}

	if (shellName === "fish") {
		return ["-l", "--init-command", buildFishInitCommand(paths.BIN_DIR)];
	}

	if (shellName === "sh" || shellName === "ksh") {
		return ["-l"];
	}

	return [];
}
