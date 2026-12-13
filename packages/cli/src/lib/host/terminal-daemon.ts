import {
	isForeignPtyDaemonManifest,
	type PtyDaemonManifest,
	readPtyDaemonManifest,
	removePtyDaemonManifest,
} from "@superset/host-service/daemon-manifest";
import {
	type DaemonProbeResult,
	type ProbeAttemptOutcome,
	probeDaemonHello,
} from "@superset/host-service/daemon-probe";
import { terminateProcess } from "./terminate";

const HELLO_TIMEOUT_MS = 1_500;
// A handoff in flight when the host stopped can leave a successor bound to the
// socket after the predecessor exits.
const MAX_DAEMONS_ON_SOCKET = 3;
// After a daemon is signalled its socket can stay connectable while it drains:
// the next probe connects but gets no hello until the listener is gone or a
// successor binds. Retry through that window instead of failing the stop.
const DRAIN_PROBE_WINDOW_MS = 4_000;
const DRAIN_HELLO_TIMEOUT_MS = 500;
const DRAIN_PROBE_RETRY_MS = 50;

function removeManifestIfUnchanged(read: PtyDaemonManifest): void {
	const current = readPtyDaemonManifest(read.organizationId);
	if (current?.pid === read.pid && current.startedAt === read.startedAt) {
		removePtyDaemonManifest(read.organizationId);
	}
}

/**
 * Stops the terminal daemon, which ends every terminal and agent under it.
 * Signals only the pid the daemon reports over its socket: the manifest pid
 * can be stale and belong to an unrelated process by now.
 * Returns the stopped daemon pids, empty when nothing listens on the socket.
 */
export async function stopTerminalDaemon(
	organizationId: string,
): Promise<number[]> {
	const manifest = readPtyDaemonManifest(organizationId);
	if (!manifest || isForeignPtyDaemonManifest(manifest)) return [];

	const stopped: number[] = [];
	for (let i = 0; i < MAX_DAEMONS_ON_SOCKET; i++) {
		let hello: DaemonProbeResult | null = null;
		let noListener = false;
		const probeDeadline =
			Date.now() +
			(stopped.length === 0 ? HELLO_TIMEOUT_MS : DRAIN_PROBE_WINDOW_MS);
		while (!hello) {
			const remainingMs = probeDeadline - Date.now();
			if (remainingMs <= 0) break;
			const outcome: ProbeAttemptOutcome = {};
			hello = await probeDaemonHello(
				manifest.socketPath,
				Math.min(
					stopped.length === 0 ? HELLO_TIMEOUT_MS : DRAIN_HELLO_TIMEOUT_MS,
					remainingMs,
				),
				outcome,
			);
			if (hello || outcome.noListener) {
				noListener = !hello;
				break;
			}
			if (stopped.length === 0 || Date.now() >= probeDeadline) break;
			await new Promise((resolve) => setTimeout(resolve, DRAIN_PROBE_RETRY_MS));
		}
		if (!hello) {
			if (noListener) break;
			throw new Error(
				"The terminal daemon did not answer on its socket, so it cannot be stopped safely. Try again.",
			);
		}
		if (!hello.daemonPid) {
			throw new Error(
				`The terminal daemon (version ${hello.daemonVersion}) does not report its pid, so it cannot be stopped safely. Run \`paradev start\` once so the host updates the daemon, then try again.`,
			);
		}
		if (stopped.includes(hello.daemonPid)) break;
		await terminateProcess(hello.daemonPid);
		stopped.push(hello.daemonPid);
	}

	removeManifestIfUnchanged(manifest);
	return stopped;
}
