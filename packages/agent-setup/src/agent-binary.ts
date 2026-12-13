import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import {
	isManagedCodingAgent,
	managedAgentBinaryPath,
} from "./managed-agent-binaries";
import { getBinDir, resolveUserHomeDir, splitSearchPath } from "./paths";

/** Home dirs whose `bin` holds Paradev's wrappers: this build's, and renamed or dev builds'. */
const WRAPPER_HOME_DIRS = [
	".paradev",
	".paradev-*",
	".superset",
	".superset-*",
];

/** The wrapper dirs as a POSIX `case` pattern, for the wrapper script's own lookup. */
export function wrapperBinDirCasePattern(): string {
	return [
		`"${getBinDir()}"`,
		...WRAPPER_HOME_DIRS.map((dir) => `"$HOME"/${dir}/bin`),
	].join("|");
}

const WRAPPER_HOME_DIR_PATTERNS = WRAPPER_HOME_DIRS.map(
	(glob) =>
		new RegExp(`^${glob.replaceAll(".", "\\.").replaceAll("*", ".*")}$`),
);

/** A PATH dir that holds Paradev's wrappers, never a real agent. */
export function isWrapperBinDir(
	dir: string,
	homeDir: string = resolveUserHomeDir(),
	platform: NodeJS.Platform = process.platform,
): boolean {
	// Windows paths are case-insensitive: PATH may spell the home differently
	// from os.homedir(), and a missed wrapper dir makes the wrapper its own agent.
	const normalize = (value: string) => {
		const resolved = path.resolve(value);
		return platform === "win32" ? resolved.toLowerCase() : resolved;
	};
	const resolved = normalize(dir);
	if (resolved === normalize(getBinDir())) return true;
	if (path.basename(resolved) !== "bin") return false;
	const parent = path.dirname(resolved);
	return (
		path.dirname(parent) === normalize(homeDir) &&
		WRAPPER_HOME_DIR_PATTERNS.some((pattern) =>
			pattern.test(path.basename(parent)),
		)
	);
}

export function isExecutableFile(filePath: string): boolean {
	try {
		if (!statSync(filePath).isFile()) return false;
		accessSync(filePath, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Windows candidate names in preference order. Native installers ship
 * `claude.exe`; npm ships `.cmd` (and sometimes `.bat`) shims. A batch shim is
 * not directly executable: callers must launch it through cmd.exe, never
 * execFile it.
 */
function binaryNames(
	binary: string,
	platform: NodeJS.Platform,
	shellShims: boolean,
): Array<{ name: string; batchShim: boolean }> {
	if (platform !== "win32") return [{ name: binary, batchShim: false }];
	const names = [
		{ name: `${binary}.exe`, batchShim: false },
		{ name: `${binary}.com`, batchShim: false },
	];
	if (shellShims) {
		names.push(
			{ name: `${binary}.cmd`, batchShim: true },
			{ name: `${binary}.bat`, batchShim: true },
		);
	}
	return names;
}

export interface ResolveAgentBinaryOptions {
	platform?: NodeJS.Platform;
	homeDir?: string;
	isExecutable?: (filePath: string) => boolean;
	/** Include Windows .cmd/.bat shims; the result then carries `batchShim`. */
	shellShims?: boolean;
}

export interface AgentBinary {
	path: string;
	/** `path`: the user's own install. `paradev`: the copy the app installed. */
	source: "path" | "paradev";
	/** Launch through cmd.exe: a batch shim cannot be handed to execFile. */
	batchShim?: boolean;
}

/**
 * The real agent binary for `binary`: the user's own on PATH first, wrapper
 * dirs skipped, then the copy the app installed. The desktop, host-service
 * and the wrapper scripts all resolve agents this way.
 */
export function resolveAgentBinary(
	binary: string,
	pathValue: string,
	options: ResolveAgentBinaryOptions = {},
): AgentBinary | null {
	const platform = options.platform ?? process.platform;
	const isExecutable = options.isExecutable ?? isExecutableFile;
	for (const dir of splitSearchPath(pathValue, platform)) {
		if (isWrapperBinDir(dir, options.homeDir, platform)) continue;
		for (const { name, batchShim } of binaryNames(
			binary,
			platform,
			options.shellShims ?? false,
		)) {
			const candidate = path.join(dir, name);
			if (isExecutable(candidate)) {
				return {
					path: candidate,
					source: "path",
					...(batchShim ? { batchShim: true } : {}),
				};
			}
		}
	}
	if (!isManagedCodingAgent(binary)) return null;
	const managed = managedAgentBinaryPath(binary);
	return isExecutable(managed) ? { path: managed, source: "paradev" } : null;
}

export function parseAgentVersion(output: string): string | null {
	return output.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/)?.[0] ?? null;
}

export interface AgentLaunchCommand {
	command: string;
	args: string[];
	/** cmd.exe quoting is already in `args`; pass this to spawn/execFile. */
	windowsVerbatimArguments?: boolean;
}

/**
 * The command to actually run an AgentBinary. A batch shim goes through
 * cmd.exe with an outer-quoted command line, because execFile cannot start
 * .cmd/.bat and cmd strips one pair of quotes on its own.
 */
export function agentLaunchCommand(
	binary: AgentBinary,
	args: readonly string[] = [],
): AgentLaunchCommand {
	if (!binary.batchShim) return { command: binary.path, args: [...args] };
	const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
	return {
		command: process.env.ComSpec?.trim() || "cmd.exe",
		args: [
			"/d",
			"/s",
			"/c",
			`"${[binary.path, ...args].map(quote).join(" ")}"`,
		],
		windowsVerbatimArguments: true,
	};
}

/** Major.minor.patch comparison; a version it can't read passes, as before. */
export function meetsMinVersion(found: string, minimum: string): boolean {
	const parts = (version: string) =>
		version
			.match(/(\d+)\.(\d+)\.(\d+)/)
			?.slice(1, 4)
			.map(Number) ?? null;
	const have = parts(found);
	const want = parts(minimum);
	if (!have || !want) return true;
	for (let i = 0; i < 3; i++) {
		if ((have[i] ?? 0) !== (want[i] ?? 0)) {
			return (have[i] ?? 0) > (want[i] ?? 0);
		}
	}
	return true;
}
