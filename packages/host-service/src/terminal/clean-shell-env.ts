import { type ChildProcess, spawn } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import {
	normalizeWindowsPathEnv,
	withAppToolsOnPath,
} from "@superset/agent-setup/paths";
import { readProcessTableAsync, signalProcessTreeAndGroups } from "@superset/pty-daemon/process-tree";
import { getManagedEnv } from "../runtime/sandbox-managed-env/sandbox-managed-env.ts";
import { resolveConfiguredShell } from "./user-shell.ts";

const SHELL_ENV_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 60_000;
const DELIMITER = "__SUPERSET_SHELL_ENV__";

const SHELL_BOOTSTRAP_KEYS = [
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"PATH",
	"TERM",
	"TMPDIR",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"__CF_USER_TEXT_ENCODING",
	"Apple_PubSub_Socket_Render",
	"COMSPEC",
	"USERPROFILE",
	"SYSTEMROOT",
	// Windows system environment: unlike a POSIX login shell there is no rc
	// file that restores these, so a terminal spawned from the snapshot loses
	// TEMP, APPDATA and the Program Files paths unless the bootstrap keeps
	// them. process.env lookups are case-insensitive on Windows.
	"WINDIR",
	"PATHEXT",
	"TEMP",
	"TMP",
	"APPDATA",
	"LOCALAPPDATA",
	"PROGRAMDATA",
	"PROGRAMFILES",
	"PROGRAMFILES(X86)",
	"PROGRAMW6432",
	"HOMEDRIVE",
	"HOMEPATH",
	"USERNAME",
	"USERDOMAIN",
	"NUMBER_OF_PROCESSORS",
	"PROCESSOR_ARCHITECTURE",
	"PROCESSOR_ARCHITEW6432",
	"OS",
	// macOS launchd sets SSH_AUTH_SOCK in the GUI session env, not via shell
	// rc files. Without these in the bootstrap, terminals lose the SSH agent
	// and git pushes over SSH fail. (#4238)
	"SSH_AUTH_SOCK",
	"SSH_AGENT_PID",
	// Proxy config — typically injected via `launchctl setenv` (corp networks),
	// not by rc files. Without these, git/curl/npm in terminals bypass the proxy.
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"ALL_PROXY",
	"http_proxy",
	"https_proxy",
	"no_proxy",
	"all_proxy",
	// Corporate CA bundles — same launchd-injected vector as proxies.
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
	"NODE_EXTRA_CA_CERTS",
	"REQUESTS_CA_BUNDLE",
	// System-level timezone override.
	"TZ",
	// Linux display server connection. Set by the display manager or session
	// script, not by rc files. The bootstrap shell only sees what we pass here,
	// so omitting these strips them from the snapshot that becomes the PTY env.
	// Terminal agents shell out to xclip/xsel/wl-paste to read images from the
	// clipboard; without a reachable display server those reads fail and image
	// paste reports "no image in the clipboard". (#5003)
	"DISPLAY",
	"XAUTHORITY",
	"WAYLAND_DISPLAY",
];

const COMMON_MACOS_PATHS = [
	"/opt/homebrew/bin",
	"/opt/homebrew/sbin",
	"/usr/local/bin",
	"/usr/local/sbin",
];

export function augmentPathForMacOS(
	env: Record<string, string>,
	platform: NodeJS.Platform = process.platform,
): void {
	if (platform !== "darwin") return;

	const currentPath = env.PATH ?? "";
	const currentEntries = currentPath.split(":").filter(Boolean);
	const pathEntries = new Set(currentEntries);
	const missingPaths = COMMON_MACOS_PATHS.filter(
		(path) => !pathEntries.has(path),
	);
	env.PATH = [...missingPaths, currentPath].filter(Boolean).join(":");
}

export function buildMinimalEnv(): Record<string, string> {
	const env: Record<string, string> = {
		DISABLE_AUTO_UPDATE: "true",
		ZSH_TMUX_AUTOSTARTED: "true",
		ZSH_TMUX_AUTOSTART: "false",
	};

	for (const key of SHELL_BOOTSTRAP_KEYS) {
		const value = process.env[key];
		if (value) env[key] = value;
	}

	augmentPathForMacOS(env);
	return env;
}

function resolveShellForEnv(): string {
	return resolveConfiguredShell(process.env);
}

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

export function parseEnvOutput(stdout: string): Record<string, string> {
	const envSection = stdout.split(DELIMITER)[1];
	if (!envSection) {
		throw new Error("Failed to parse shell env output - delimiter not found");
	}

	const result: Record<string, string> = {};
	for (const line of envSection.split("\n")) {
		if (!ENV_KEY_RE.test(line)) continue;
		const idx = line.indexOf("=");
		result[line.slice(0, idx)] = line.slice(idx + 1);
	}

	if (Object.keys(result).length === 0) {
		throw new Error(
			"Shell env resolution returned empty - shell may have failed to start",
		);
	}

	return result;
}

/**
 * Parses `KEY=VALUE` lines from `cmd /c set` or PowerShell's environment
 * enumeration. cmd also prints pseudo-variables for the current directory of
 * each drive (`=C:=C:\...`); those have an empty name and are dropped.
 */
export function parseWindowsEnvOutput(stdout: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const raw of stdout.split(/\r?\n/)) {
		if (!raw || raw.startsWith("=")) continue;
		const idx = raw.indexOf("=");
		if (idx <= 0) continue;
		result[raw.slice(0, idx)] = raw.slice(idx + 1);
	}
	if (Object.keys(result).length === 0) {
		throw new Error(
			"Windows shell env resolution returned empty - shell may have failed to start",
		);
	}
	return normalizeWindowsPathEnv(result, "win32");
}

function shellBasename(shell: string): string {
	return path.basename(shell).toLowerCase().replace(/\.exe$/, "");
}

/**
 * The login-shell probe is POSIX syntax (`-i -l -c`). cmd.exe and PowerShell
 * reject those flags, so each gets its own env dump invocation. cmd is the
 * default Windows shell (COMSPEC).
 */
function windowsShellEnvInvocation(shell: string): string[] {
	const name = shellBasename(shell);
	if (name === "powershell" || name === "pwsh") {
		return [
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			"[Environment]::GetEnvironmentVariables().GetEnumerator() | ForEach-Object { \"$($_.Key)=$($_.Value)\" }",
		];
	}
	return ["/d", "/s", "/c", "set"];
}

function spawnCleanShellEnv(): Promise<Record<string, string>> {
	return new Promise((resolve, reject) => {
		const isWindows = process.platform === "win32";
		const shell = resolveShellForEnv();
		const env = buildMinimalEnv();
		if (isWindows) {
			env.COMSPEC = shell;
		} else {
			env.SHELL = shell;
		}
		const command = `echo -n "${DELIMITER}"; command env; echo -n "${DELIMITER}"; exit`;
		const args = isWindows
			? windowsShellEnvInvocation(shell)
			: ["-i", "-l", "-c", command];

		// Anchor at $HOME so the snapshot shell doesn't inherit a cwd
		// host-service has no control over. Tools called from interactive
		// rc files — brew is the recurring offender (#4025) — abort when
		// pwd isn't readable to the invoking user, and Electron helpers
		// can land at /private/var/... or similar at launch.
		const cwd = isWindows
			? env.USERPROFILE || os.homedir()
			: env.HOME || os.homedir();

		let child: ChildProcess;
		try {
			child = spawn(shell, args, {
				detached: !isWindows,
				stdio: ["ignore", "pipe", "ignore"],
				env,
				cwd,
				windowsHide: true,
			});
		} catch (error) {
			return reject(
				new Error(
					`Failed to spawn shell ${shell}: ${error instanceof Error ? error.message : error}`,
				),
			);
		}

		const stdoutBuffers: Buffer[] = [];

		// Settling releases this process's read end of the stdout pipe. The
		// shell's rc files run whatever the user put there, and a daemon they
		// start inherits the shell's stdout: it keeps the write end open
		// after the shell exits, so `close` never fires on its own and, without
		// this, the descriptor stays in this process's table until that
		// daemon dies. Every timed-out resolution then leaked one more (nothing
		// is cached on failure, and the credential path resolves the env on
		// every status poll), until the table filled and git could not be
		// spawned at all — see HOST-SERVICE-4E.
		let settled = false;
		const settle = (outcome: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			child.stdout?.destroy();
			outcome();
		};

		// Completion is the shell exiting with its output fully read: the shell
		// prints the closing delimiter itself, immediately before `exit`, so
		// once both have happened nothing that arrives later can matter. `exit`
		// can fire before the pipe has been drained, so both orderings are
		// handled; `close` still covers a shell that exited without ever
		// printing the delimiter.
		let exit: { code: number | null; signal: NodeJS.Signals | null } | null =
			null;
		const finishIfOutputComplete = () => {
			if (!exit) return;
			// Windows shells print the env dump without our delimiters; wait for
			// 'close' so the pipe is fully drained before parsing.
			if (isWindows) return;
			const stdout = Buffer.concat(stdoutBuffers).toString("utf8");
			if (stdout.split(DELIMITER).length > 2) finish(exit.code, exit.signal);
		};

		child.stdout?.on("data", (data: Buffer) => {
			stdoutBuffers.push(data);
			finishIfOutputComplete();
		});

		const timeout = setTimeout(async () => {
			if (child.pid) {
				// Windows: read the CIM table without blocking this process's
				// loop, then signal from the snapshot.
				const table =
					process.platform === "win32"
						? await readProcessTableAsync()
						: undefined;
				signalProcessTreeAndGroups(
					child.pid,
					"SIGKILL",
					table ? { table } : {},
				);
			} else {
				try {
					child.kill("SIGKILL");
				} catch {
					// Already exited.
				}
			}

			settle(() =>
				reject(
					new Error(
						`Shell env resolution timed out after ${SHELL_ENV_TIMEOUT_MS}ms`,
					),
				),
			);
		}, SHELL_ENV_TIMEOUT_MS);

		child.on("error", (error) => {
			settle(() =>
				reject(new Error(`Shell process error for ${shell}: ${error.message}`)),
			);
		});

		child.on("exit", (code, signal) => {
			exit = { code, signal };
			finishIfOutputComplete();
		});

		child.on("close", finish);

		function finish(code: number | null, signal: NodeJS.Signals | null) {
			settle(() => {
				const stdout = Buffer.concat(stdoutBuffers).toString("utf8");

				if (code !== 0 && code !== null) {
					return reject(
						new Error(
							`Shell ${shell} exited with code ${code}${signal ? `, signal ${signal}` : ""}`,
						),
					);
				}

				try {
					resolve(
						isWindows
							? parseWindowsEnvOutput(stdout)
							: parseEnvOutput(stdout),
					);
				} catch (error) {
					const detail = error instanceof Error ? error.message : String(error);
					reject(new Error(`${detail} (shell=${shell})`));
				}
			});
		}

		child.unref();
	});
}

let cache: Record<string, string> | null = null;
let cacheTime = 0;

export async function getStrictShellEnvironment(): Promise<
	Record<string, string>
> {
	if (cache && Date.now() - cacheTime < CACHE_TTL_MS) {
		return { ...cache };
	}

	const env = await spawnCleanShellEnv();
	cache = env;
	cacheTime = Date.now();
	return { ...cache };
}

/**
 * Env for spawning the user's own tools (`git`, `gh`) — their login shell's,
 * so the app resolves the same binaries and auth the terminal does. Falls
 * back to this process's env with the macOS PATH repaired: a GUI-launched
 * app inherits launchd's bare PATH, which has no Homebrew.
 */
export async function getToolEnvironment(): Promise<Record<string, string>> {
	const env = await getStrictShellEnvironment().catch(() => {
		const env = { ...process.env } as Record<string, string>;
		augmentPathForMacOS(env);
		return env;
	});
	// The login-shell snapshot is cached and predates the control plane's
	// push on a sandbox; the managed set wins over it, as it does in terminals.
	return withAppToolsOnPath({ ...env, ...getManagedEnv() });
}

export function clearStrictShellEnvCache(): void {
	cache = null;
	cacheTime = 0;
}
