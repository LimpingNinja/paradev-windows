import { randomUUID } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const USERNAME = "x-access-token";

export function posixAskpassScript(token: string): string {
	return `#!/bin/sh
case "$1" in
  Username*) echo "${USERNAME}" ;;
  *) echo "${token}" ;;
esac
`;
}

/** cmd.exe expands `%` and treats `^&|<>()` as syntax, even inside a block. */
function escapeForCmdEcho(value: string): string {
	return value.replace(/%/g, "%%").replace(/[\^&|<>()]/g, "^$&");
}

export function windowsAskpassScript(token: string): string {
	return [
		"@echo off",
		'set "PARADEV_ASKPASS_PROMPT=%~1"',
		'if /i "%PARADEV_ASKPASS_PROMPT:~0,8%"=="Username" (',
		`  echo ${USERNAME}`,
		") else (",
		`  echo ${escapeForCmdEcho(token)}`,
		")",
		"",
	].join("\r\n");
}

export async function writeTempAskpass(
	token: string,
	platform: NodeJS.Platform = process.platform,
): Promise<string> {
	const isWindows = platform === "win32";
	const filePath = join(
		tmpdir(),
		`git-askpass-${randomUUID()}.${isWindows ? "cmd" : "sh"}`,
	);
	await writeFile(
		filePath,
		isWindows ? windowsAskpassScript(token) : posixAskpassScript(token),
	);
	await chmod(filePath, 0o700);
	return filePath;
}
