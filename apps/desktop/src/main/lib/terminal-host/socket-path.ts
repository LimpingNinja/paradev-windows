import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";

/**
 * Windows has no Unix sockets: the daemon listens on a named pipe instead.
 * The name is scoped to the user and to the app home, so two installs that use
 * different homes never share a daemon. The pipe's ACL is the creator's, and
 * the daemon still authenticates every client with its token.
 */
function windowsPipePath(home: string): string {
	const id = createHash("sha256")
		.update(resolve(home))
		.digest("hex")
		.slice(0, 16);
	const user = (process.env.USERNAME ?? userInfo().username ?? "user").replace(
		/[^A-Za-z0-9_.-]/g,
		"_",
	);
	return `\\\\.\\pipe\\paradev-terminal-${user}-${id}`;
}

export function terminalHostSocketPath(
	home: string,
	temporaryRoot = tmpdir(),
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform === "win32") return windowsPipePath(home);

	const path = join(home, "terminal-host.sock");
	// Darwin limits Unix socket paths to 104 bytes, including the terminator.
	if (Buffer.byteLength(path) < 104) return path;
	const id = createHash("sha256")
		.update(resolve(home))
		.digest("hex")
		.slice(0, 16);
	const directoryName = `paradev-terminal-${userInfo().uid}`;
	let directory = join(temporaryRoot, directoryName);
	if (Buffer.byteLength(join(directory, `${id}.sock`)) >= 104) {
		directory = join("/tmp", directoryName);
	}
	try {
		mkdirSync(directory, { mode: 0o700 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const info = lstatSync(directory);
	if (
		!info.isDirectory() ||
		info.uid !== userInfo().uid ||
		(info.mode & 0o077) !== 0
	) {
		throw new Error(
			"Terminal socket directory is not private to the current user",
		);
	}
	return join(directory, `${id}.sock`);
}

/** Whether a socket path is a named pipe rather than a filesystem entry. */
export function isNamedPipePath(socketPath: string): boolean {
	return socketPath.startsWith("\\\\.\\pipe\\");
}
