import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { resolveAppHomeDir } from "@superset/agent-setup/paths";
import { HOST_INSTALL_SOURCE_ENV } from "@superset/shared/host-version";
import { publicEnvPair } from "@superset/shared/public-env";
import {
	MAX_HOST_LOG_BYTES,
	openRotatingLogFd,
} from "@superset/shared/rotating-log";
import type { ApiClient } from "../api-client";
import { env, isDesktopBundled } from "../env";
import { installCommand } from "../platform";
import {
	ensureManifestDir,
	type HostServiceManifest,
	hostDbPath,
	hostServiceLogPath,
	writeManifest,
} from "./manifest";
import { getRelayUrl } from "./relay-url";

const HEALTH_POLL_INTERVAL_MS = 200;
const HEALTH_POLL_TIMEOUT_MS = 10_000;

export interface SpawnHostOptions {
	organizationId: string;
	sessionToken: string;
	authConfigPath?: string;
	api: ApiClient;
	port?: number;
	daemon: boolean;
	autoUpdate?: boolean;
}

export interface HostExit {
	code: number | null;
	signal: NodeJS.Signals | null;
}

export interface SpawnHostResult {
	pid: number;
	port: number;
	secret: string;
	exited: Promise<HostExit>;
}

export function describeHostExit(exit: HostExit): string {
	if (exit.signal) return `killed by ${exit.signal}`;
	return `exit code ${exit.code ?? "unknown"}`;
}

async function findFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			if (addr && typeof addr === "object") {
				const { port } = addr;
				server.close(() => resolve(port));
			} else {
				server.close(() => reject(new Error("Could not get port")));
			}
		});
		server.on("error", reject);
	});
}

async function pollHealth(port: number, secret: string): Promise<boolean> {
	const deadline = Date.now() + HEALTH_POLL_TIMEOUT_MS;
	while (Date.now() < deadline) {
		try {
			const controller = new AbortController();
			const timeout = setTimeout(() => controller.abort(), 2_000);
			const res = await fetch(`http://127.0.0.1:${port}/trpc/health.check`, {
				signal: controller.signal,
				headers: { Authorization: `Bearer ${secret}` },
			});
			clearTimeout(timeout);
			if (res.ok) return true;
		} catch {
			// not ready
		}
		await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
	}
	return false;
}

export interface HostCommand {
	command: string;
	args: string[];
	env: Record<string, string>;
}

/**
 * Resolve the host-service launch command.
 *
 * When running as a compiled binary, the POSIX bundle ships a sibling
 * `superset-host` wrapper in bin/. Windows has no wrapper to signal: the CLI
 * runs the bundled Node runtime on host-service.js directly, so the pid in the
 * manifest is the host itself and `stop` terminates it, not a launcher that
 * would orphan it. NODE_PATH mirrors the wrapper so the native addons resolve
 * from lib/node_modules. In dev (`bun run dev`), override via SUPERSET_HOST_BIN.
 */
export function resolveHostCommand(
	{
		platform = process.platform,
		execPath = process.execPath,
		env = process.env,
	}: {
		platform?: NodeJS.Platform;
		execPath?: string;
		env?: NodeJS.ProcessEnv;
	} = {},
): HostCommand {
	if (env.SUPERSET_HOST_BIN) {
		return {
			command: env.SUPERSET_HOST_BIN,
			args: [],
			env: {},
		};
	}
	if (platform === "win32") {
		const libDir = join(dirname(dirname(execPath)), "lib");
		return {
			command: join(libDir, "node.exe"),
			args: [join(libDir, "host-service.js")],
			env: { NODE_PATH: join(libDir, "node_modules") },
		};
	}
	return {
		command: join(dirname(execPath), "superset-host"),
		args: [],
		env: {},
	};
}

function resolveMigrationsFolder(): string {
	if (process.env.HOST_MIGRATIONS_FOLDER) {
		return process.env.HOST_MIGRATIONS_FOLDER;
	}
	// Compiled layout: <bundle>/bin/superset → <bundle>/share/migrations
	const cliBin = process.execPath;
	const bundleRoot = dirname(dirname(cliBin));
	return join(bundleRoot, "share", "migrations");
}

export async function spawnHostService(
	options: SpawnHostOptions,
	spawnProcess: typeof spawn = spawn,
): Promise<SpawnHostResult> {
	const host = resolveHostCommand();
	const missingPath = [host.command, ...host.args].find(
		(path) => !existsSync(path),
	);
	if (missingPath) {
		if (isDesktopBundled()) {
			throw new Error(
				`\`paradev start\` is not available in the CLI bundled with the Paradev desktop app; the app runs the host service itself. For headless use, install the standalone CLI: ${installCommand()}`,
			);
		}
		throw new Error(
			`superset-host binary not found at ${missingPath}. Set SUPERSET_HOST_BIN to override.`,
		);
	}

	const port = options.port ?? (await findFreePort());
	const secret = randomBytes(32).toString("hex");
	const migrationsFolder = resolveMigrationsFolder();
	const relayUrl = await getRelayUrl(options.api);

	// Daemon output goes to the same per-org host-service.log the desktop
	// writes — with stdio ignored, a failed cloud registration was logged
	// nowhere on CLI-only installs (issue #6415).
	if (options.daemon) ensureManifestDir(options.organizationId);
	const logFd = options.daemon
		? openRotatingLogFd(
				hostServiceLogPath(options.organizationId),
				MAX_HOST_LOG_BYTES,
			)
		: -1;
	const child = spawnProcess(host.command, host.args, {
		stdio: options.daemon
			? logFd === -1
				? "ignore"
				: ["ignore", logFd, logFd]
			: "inherit",
		detached: options.daemon,
		// A detached console child gets its own console window on Windows.
		windowsHide: options.daemon,
		env: {
			...process.env,
			...host.env,
			ORGANIZATION_ID: options.organizationId,
			AUTH_TOKEN: options.sessionToken,
			...(options.authConfigPath
				? { SUPERSET_AUTH_CONFIG_PATH: options.authConfigPath }
				: {}),
			SUPERSET_API_URL: env.SUPERSET_API_URL,
			RELAY_URL: relayUrl,
			PORT: String(port),
			HOST_SERVICE_PORT: String(port),
			HOST_SERVICE_SECRET: secret,
			HOST_DB_PATH: hostDbPath(options.organizationId),
			HOST_MIGRATIONS_FOLDER: migrationsFolder,
			// A standalone install can replace itself in place (system.update);
			// the host-service reports this so clients offer the right action.
			[HOST_INSTALL_SOURCE_ENV]: "cli",
			SUPERSET_HOST_AUTO_UPDATE: String(options.autoUpdate ?? false),
			// The desktop injects this into hosts it spawns
			// (host-service-coordinator.ts); without it the host's PTYs get no
			// SUPERSET_HOME_DIR and every managed agent hook self-disables on
			// its own guard (#6254).
			...publicEnvPair("HOME_DIR", resolveAppHomeDir()),
		},
	});

	const exited = new Promise<HostExit>((resolve) => {
		child.once("exit", (code, signal) => resolve({ code, signal }));
	});

	if (logFd !== -1) {
		try {
			closeSync(logFd);
		} catch {}
	}

	if (!child.pid) {
		throw new Error("Failed to spawn host-service");
	}

	const healthy = await pollHealth(port, secret);
	if (!healthy) {
		child.kill("SIGTERM");
		throw new Error(
			`Host service failed to start within ${HEALTH_POLL_TIMEOUT_MS}ms`,
		);
	}

	const manifest: HostServiceManifest = {
		pid: child.pid,
		endpoint: `http://127.0.0.1:${port}`,
		authToken: secret,
		startedAt: Date.now(),
		organizationId: options.organizationId,
	};
	try {
		writeManifest(manifest);
	} catch (error) {
		child.kill("SIGTERM");
		throw error;
	}

	if (options.daemon) {
		child.unref();
	}

	return { pid: child.pid, port, secret, exited };
}
