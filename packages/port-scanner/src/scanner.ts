import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import {
	EXEC_TIMEOUT_MS,
	lsofCommand,
	psCommand,
	runTolerant,
} from "./exec.ts";
import { getListeningPortsLinuxProcfs } from "./procfs.ts";

const execFileAsync = promisify(execFile);

export interface PortInfo {
	port: number;
	pid: number;
	address: string;
	processName: string;
}

export interface ProcessTableEntry {
	pid: number;
	ppid: number;
	startedAt?: number;
}

const WINDOWS_COMMAND_TIMEOUT_MS = 10_000;
const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-Command"];

/**
 * One system-wide process-table read. Each read spawns a full `ps` (or a
 * PowerShell CIM query on Windows), so a scan reads the table once and
 * derives everything (session trees, detached-process attribution) from that
 * single snapshot.
 *
 * Throws when the table can't be read, so callers can keep previous state
 * instead of treating every session as exited.
 */
export async function readProcessTable(): Promise<ProcessTableEntry[]> {
	if (os.platform() !== "win32") return readProcessTablePs();
	return readProcessTableWindows();
}

async function readProcessTableWindows(): Promise<ProcessTableEntry[]> {
	const { stdout } = await execFileAsync(
		"powershell",
		[
			...POWERSHELL_ARGS,
			"Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate -ErrorAction Stop | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { '' }) }",
		],
		{
			maxBuffer: 10 * 1024 * 1024,
			timeout: WINDOWS_COMMAND_TIMEOUT_MS,
			windowsHide: true,
		},
	);
	return parseWindowsProcessTable(stdout);
}

export function parseWindowsProcessTable(output: string): ProcessTableEntry[] {
	const table: ProcessTableEntry[] = [];
	for (const line of output.split(/\r?\n/)) {
		const match = line.match(/^\s*(\d+)\s+(\d+)(?:\s+(\d+))?\s*$/);
		if (!match?.[1] || !match[2]) continue;
		const pid = Number(match[1]);
		if (pid <= 0) continue;
		table.push({
			pid,
			ppid: Number(match[2]),
			...(match[3] ? { startedAt: Number(match[3]) } : {}),
		});
	}
	return table;
}

async function readProcessTablePs(): Promise<ProcessTableEntry[]> {
	const { stdout } = await execFileAsync(
		psCommand(),
		["-A", "-o", "pid=,ppid="],
		{
			maxBuffer: 10 * 1024 * 1024,
			timeout: EXEC_TIMEOUT_MS,
		},
	);
	return parseProcessTable(stdout);
}

export function parseProcessTable(output: string): ProcessTableEntry[] {
	const table: ProcessTableEntry[] = [];
	for (const line of output.split("\n")) {
		const match = line.match(/^\s*(\d+)\s+(\d+)\s*$/);
		if (match?.[1] && match[2]) {
			table.push({ pid: Number(match[1]), ppid: Number(match[2]) });
		}
	}
	return table;
}

/**
 * Get the process tree (root + descendants) for each of the given root PIDs
 * from a process-table snapshot. Roots that are not in the table are absent
 * from the returned map.
 */
export function buildProcessTrees(
	table: ProcessTableEntry[],
	rootPids: number[],
): Map<number, number[]> {
	const trees = new Map<number, number[]>();
	if (rootPids.length === 0) return trees;

	const startedAtByPid = new Map(table.map((row) => [row.pid, row.startedAt]));
	const childrenByPpid = new Map<number, number[]>();
	const alivePids = new Set<number>();
	for (const { pid, ppid, startedAt } of table) {
		alivePids.add(pid);
		const parentStartedAt = startedAtByPid.get(ppid);
		if (
			startedAt !== undefined &&
			parentStartedAt !== undefined &&
			startedAt < parentStartedAt
		) {
			continue;
		}
		const siblings = childrenByPpid.get(ppid);
		if (siblings) siblings.push(pid);
		else childrenByPpid.set(ppid, [pid]);
	}

	for (const rootPid of rootPids) {
		if (!alivePids.has(rootPid)) continue;
		const pids: number[] = [];
		const seen = new Set<number>();
		const stack = [rootPid];
		while (stack.length > 0) {
			const pid = stack.pop();
			if (pid === undefined || seen.has(pid)) continue;
			seen.add(pid);
			pids.push(pid);
			const children = childrenByPpid.get(pid);
			if (children) stack.push(...children);
		}
		trees.set(rootPid, pids);
	}

	return trees;
}

/**
 * Convenience wrapper: one table read, then trees for the given roots.
 */
export async function getProcessTreesForPids(
	rootPids: number[],
): Promise<Map<number, number[]>> {
	if (rootPids.length === 0) return new Map();
	return buildProcessTrees(await readProcessTable(), rootPids);
}

/**
 * Get listening TCP ports for a set of PIDs
 * Cross-platform implementation using lsof (macOS/Linux) or netstat (Windows)
 */
export async function getListeningPortsForPids(
	pids: number[],
	signal?: AbortSignal,
): Promise<PortInfo[]> {
	if (pids.length === 0) return [];

	const platform = os.platform();

	if (platform === "linux") {
		return getListeningPortsLinuxProcfs(pids, signal);
	}
	if (platform === "darwin") {
		return getListeningPortsLsof(pids, signal);
	}
	if (platform === "win32") {
		return getListeningPortsWindows(pids, signal);
	}

	return [];
}

export function getSystemListeningPorts(
	signal?: AbortSignal,
): Promise<PortInfo[] | null> {
	if (os.platform() !== "darwin") return Promise.resolve(null);
	return getListeningPortsLsof(null, signal);
}

async function getListeningPortsLsof(
	pids: number[] | null,
	signal?: AbortSignal,
): Promise<PortInfo[]> {
	try {
		const pidSet = pids ? new Set(pids) : null;
		// -a: AND the selectors — without it lsof ORs -p with -iTCP and
		//     walks every process on the machine, only to be filtered below
		// -p: filter by PIDs
		// -iTCP: only TCP connections
		// -sTCP:LISTEN: only listening sockets
		// -P: don't convert port numbers to names
		// -n: don't resolve hostnames
		const output = await runTolerant(
			lsofCommand(),
			[
				...(pids ? ["-a", "-p", pids.join(",")] : []),
				"-iTCP",
				"-sTCP:LISTEN",
				"-P",
				"-n",
			],
			{
				maxBuffer: 10 * 1024 * 1024,
				timeout: EXEC_TIMEOUT_MS,
				signal,
				allowPartialOutput: pids !== null,
			},
		);

		if (!output.trim()) return [];

		const ports: PortInfo[] = [];
		const lines = output.trim().split("\n").slice(1);

		for (const line of lines) {
			if (!line.trim()) continue;

			// Format: COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME
			// Example: node 12345 user 23u IPv4 0x1234 0t0 TCP *:3000 (LISTEN)
			const columns = line.split(/\s+/);
			const processName = columns[0];
			const pidStr = columns[1];
			const name = columns[columns.length - 2]; // before (LISTEN)
			if (
				columns.length < 10 ||
				processName === undefined ||
				pidStr === undefined ||
				name === undefined
			) {
				continue;
			}

			const pid = Number.parseInt(pidStr, 10);

			// Defense in depth: -a should guarantee only requested PIDs appear,
			// but a stray line must never attribute another process's port to a session
			if (pidSet && !pidSet.has(pid)) continue;

			// Parse address:port from NAME column
			// Formats: *:3000, 127.0.0.1:3000, [::1]:3000, [::]:3000
			const match = name.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
			if (!match) continue;

			// match[3] is the mandatory port group; one of match[1]/[2] is the host.
			const portStr = match[3];
			if (portStr === undefined) continue;
			const address = match[1] || match[2] || "*";
			const port = Number.parseInt(portStr, 10);

			if (port < 1 || port > 65535) continue;

			ports.push({
				port,
				pid,
				address: address === "*" ? "0.0.0.0" : address,
				processName,
			});
		}

		return ports;
	} catch (error) {
		if (pids) return [];
		signal?.throwIfAborted();
		const failure = error as NodeJS.ErrnoException & {
			signal?: string;
			killed?: boolean;
		};
		throw new Error("Could not inspect listening TCP sockets", {
			cause: {
				code: failure?.code,
				signal: failure?.signal,
				killed: failure?.killed,
			},
		});
	}
}

async function getListeningPortsWindows(
	pids: number[],
	signal?: AbortSignal,
): Promise<PortInfo[]> {
	try {
		const { stdout: output } = await execFileAsync("netstat", ["-ano"], {
			maxBuffer: 10 * 1024 * 1024,
			timeout: EXEC_TIMEOUT_MS,
			signal,
			windowsHide: true,
		});
		const listening = parseNetstatListening(output, new Set(pids));
		if (listening.length === 0) return [];

		const names = await getProcessNamesWindows(
			[...new Set(listening.map((entry) => entry.pid))],
			signal,
		);
		return listening.map((entry) => ({
			...entry,
			processName: names.get(entry.pid) ?? "unknown",
		}));
	} catch {
		return [];
	}
}

const NETSTAT_UNBOUND_REMOTE = /^(?:0\.0\.0\.0|\[::\]):0$/;

// The state column is localized and can contain whitespace, so a listening
// TCP row is recognized by its unbound remote address instead of the word
// LISTENING, and the pid comes from the last column.
export function parseNetstatListening(
	output: string,
	pidSet: ReadonlySet<number>,
): Omit<PortInfo, "processName">[] {
	const ports: Omit<PortInfo, "processName">[] = [];
	for (const line of output.split(/\r?\n/)) {
		const columns = line.trim().split(/\s+/);
		if (columns.length < 5) continue;
		const [proto, localAddr, remoteAddr] = columns;
		const pidStr = columns[columns.length - 1];
		if (!proto?.toUpperCase().startsWith("TCP")) continue;
		if (!remoteAddr || !NETSTAT_UNBOUND_REMOTE.test(remoteAddr)) continue;

		const pid = Number.parseInt(pidStr ?? "", 10);
		if (!pidSet.has(pid)) continue;

		const match = localAddr?.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
		const portStr = match?.[3];
		if (!match || portStr === undefined) continue;
		const port = Number.parseInt(portStr, 10);
		if (port < 1 || port > 65535) continue;

		ports.push({ port, pid, address: match[1] || match[2] || "0.0.0.0" });
	}
	return ports;
}

async function getProcessNamesWindows(
	pids: number[],
	signal?: AbortSignal,
): Promise<Map<number, string>> {
	const names = new Map<number, string>();
	const validPids = pids.filter((pid) => Number.isInteger(pid) && pid > 0);
	if (validPids.length === 0) return names;
	try {
		const { stdout } = await execFileAsync(
			"powershell",
			[
				...POWERSHELL_ARGS,
				`Get-Process -Id ${validPids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { '{0} {1}' -f $_.Id, $_.ProcessName }; exit 0`,
			],
			{ timeout: WINDOWS_COMMAND_TIMEOUT_MS, signal, windowsHide: true },
		);
		for (const line of stdout.split(/\r?\n/)) {
			const match = line.match(/^\s*(\d+)\s+(.+?)\s*$/);
			if (match?.[1] && match[2]) names.set(Number(match[1]), match[2]);
		}
	} catch {
		// Names are cosmetic; ports still report as "unknown".
	}
	return names;
}
