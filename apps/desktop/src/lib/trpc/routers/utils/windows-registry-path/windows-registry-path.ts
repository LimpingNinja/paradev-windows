import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type RegistryPathRunner = () => Promise<string>;

const REGISTRY_PATH_TTL_MS = 30_000;
const REGISTRY_PATH_TIMEOUT_MS = 5_000;

const READ_REGISTRY_PATH_SCRIPT = [
	"[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
	"$o='DoNotExpandEnvironmentNames'",
	"(Get-Item 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment').GetValue('Path','',$o)",
	"(Get-Item 'HKCU:\\Environment').GetValue('Path','',$o)",
].join(";");

const defaultRunner: RegistryPathRunner = async () => {
	const { stdout } = await execFileAsync(
		"powershell.exe",
		["-NoProfile", "-NonInteractive", "-Command", READ_REGISTRY_PATH_SCRIPT],
		{ encoding: "utf8", timeout: REGISTRY_PATH_TIMEOUT_MS, windowsHide: true },
	);
	return stdout;
};

export function expandWindowsEnvVars(
	value: string,
	env: Record<string, string | undefined>,
): string {
	const lookup = new Map<string, string>();
	for (const [key, envValue] of Object.entries(env)) {
		if (typeof envValue === "string") lookup.set(key.toUpperCase(), envValue);
	}
	return value.replace(/%([^%;]+)%/g, (match, name: string) => {
		return lookup.get(name.toUpperCase()) ?? match;
	});
}

/** Output holds the machine Path on the first line and the user Path on the second. */
export function parseRegistryPathOutput(
	stdout: string,
	env: Record<string, string | undefined>,
): string[] {
	const [machinePath = "", userPath = ""] = stdout.split(/\r?\n/);
	return [machinePath, userPath]
		.flatMap((value) => value.split(";"))
		.map((entry) => expandWindowsEnvVars(entry.trim(), env))
		.filter((entry) => entry.length > 0 && !entry.includes("%"));
}

function normalizeWindowsPathEntry(entry: string): string {
	return entry.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

/** Appends registry entries missing from the current PATH, so app-managed entries keep precedence. */
export function mergeWindowsPath(
	currentPath: string,
	registryEntries: string[],
): string {
	const currentEntries = currentPath.split(";").filter(Boolean);
	const seen = new Set(currentEntries.map(normalizeWindowsPathEntry));
	const missing: string[] = [];
	for (const entry of registryEntries) {
		const normalized = normalizeWindowsPathEntry(entry);
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		missing.push(entry);
	}
	return [...currentEntries, ...missing].join(";");
}

export function getPathKey(env: Record<string, string | undefined>): string {
	return Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
}

/** Sets PATH under its existing key, dropping case variants that Windows would merge unpredictably. */
export function setWindowsPath(
	env: Record<string, string | undefined>,
	value: string,
): void {
	const pathKey = getPathKey(env);
	for (const key of Object.keys(env)) {
		if (key !== pathKey && key.toUpperCase() === "PATH") delete env[key];
	}
	env[pathKey] = value;
}

interface RegistryPathCache {
	entries: string[];
	time: number;
}

export interface WindowsRegistryPathReader {
	read(options?: { forceRefresh?: boolean }): Promise<string[]>;
	clear(): void;
}

export function createWindowsRegistryPathReader({
	runner = defaultRunner,
	env = process.env,
	now = Date.now,
	ttlMs = REGISTRY_PATH_TTL_MS,
}: {
	runner?: RegistryPathRunner;
	env?: Record<string, string | undefined>;
	now?: () => number;
	ttlMs?: number;
} = {}): WindowsRegistryPathReader {
	let cache: RegistryPathCache | null = null;
	return {
		async read(options) {
			if (!options?.forceRefresh && cache && now() - cache.time < ttlMs) {
				return cache.entries;
			}
			try {
				const entries = parseRegistryPathOutput(await runner(), env);
				cache = { entries, time: now() };
				return entries;
			} catch (error) {
				console.warn("[shell-env] Failed to read the registry Path:", error);
				return cache?.entries ?? [];
			}
		},
		clear() {
			cache = null;
		},
	};
}
