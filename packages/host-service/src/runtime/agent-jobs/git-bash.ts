import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

function isFile(filePath: string): boolean {
	try {
		return statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const key = Object.keys(env).find(
		(candidate) => candidate.toUpperCase() === name,
	);
	return key ? env[key] : undefined;
}

/**
 * Git for Windows' bash, the shell Claude Code also runs commands in. A plain
 * `bash` on Windows PATH is often WSL's System32\bash.exe, which runs commands
 * in a Linux VM with other paths. Honors CLAUDE_CODE_GIT_BASH_PATH like
 * Claude Code; null when Git for Windows is not installed.
 */
export function findGitBash(
	env: NodeJS.ProcessEnv,
	exists: (filePath: string) => boolean = isFile,
): string | null {
	const configured = envValue(env, "CLAUDE_CODE_GIT_BASH_PATH");
	if (configured && exists(configured)) return configured;
	for (const dir of (envValue(env, "PATH") ?? "").split(";")) {
		if (!dir || !exists(path.win32.join(dir, "git.exe"))) continue;
		const candidate = path.win32.join(dir, "..", "bin", "bash.exe");
		if (exists(candidate)) return path.win32.normalize(candidate);
	}
	for (const root of [
		envValue(env, "PROGRAMFILES"),
		envValue(env, "LOCALAPPDATA") &&
			path.win32.join(envValue(env, "LOCALAPPDATA") ?? "", "Programs"),
	]) {
		if (!root) continue;
		const candidate = path.win32.join(root, "Git", "bin", "bash.exe");
		if (exists(candidate)) return candidate;
	}
	return null;
}

/**
 * Git Bash starts background jobs through short-lived MSYS helper processes,
 * so the Windows parent chain breaks and taskkill /T misses them. The job
 * records its MSYS pid first; MSYS kill then signals the whole group.
 */
export function withMsysPidRecord(command: string, pidFile: string): string {
	const posixPath = pidFile.replaceAll(path.win32.sep, "/");
	return `printf '%s' $$ > '${posixPath.replaceAll("'", "'\\''")}'; ${command}`;
}

export function readMsysPid(pidFile: string): string | null {
	try {
		const pid = readFileSync(pidFile, "utf8").trim();
		return /^\d+$/.test(pid) ? pid : null;
	} catch {
		return null;
	}
}

export function killMsysGroup(
	gitBash: string,
	msysPid: string,
	signal: NodeJS.Signals,
	exists: (filePath: string) => boolean = isFile,
): void {
	const bashDir = path.win32.dirname(gitBash);
	const kill = [
		path.win32.join(bashDir, "kill.exe"),
		path.win32.join(bashDir, "..", "usr", "bin", "kill.exe"),
	].find(exists);
	if (!kill) return;
	execFile(
		kill,
		[`-${signal.replace(/^SIG/, "")}`, "--", `-${msysPid}`],
		{ windowsHide: true },
		() => {},
	);
}
