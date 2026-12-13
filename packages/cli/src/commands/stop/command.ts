import { boolean, CLIError, string } from "@superset/cli-framework";
import { command } from "../../lib/command";
import {
	isForeignManifest,
	readManifest,
	removeManifestIfOwnedBy,
} from "../../lib/host/manifest";
import { stopTerminalDaemon } from "../../lib/host/terminal-daemon";
import { terminateProcess } from "../../lib/host/terminate";
import { resolveOrganizationFromContext } from "../../lib/resolve-org";

const ORGANIZATION_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default command({
	sandbox: false,
	description: "Stop the host service daemon",
	options: {
		terminals: boolean().desc(
			"Also stop the terminal daemon, ending every terminal and agent",
		),
		org: string().desc(
			"Organization the host runs under (id, slug, or name); defaults to active. An id needs no network, so it works with a revoked key",
		),
	},
	run: async ({ ctx, options }) => {
		const organization = options.org
			? ORGANIZATION_ID.test(options.org)
				? { id: options.org, name: options.org }
				: await resolveOrganizationFromContext(
						ctx.api,
						ctx.config.organizationId,
						options.org,
					)
			: await ctx.api.user.myOrganization.query();
		if (!organization)
			throw new CLIError("No active organization", "Run: paradev auth login");

		const manifest = readManifest(organization.id);

		let terminalDaemonPids: number[] = [];
		const stopTerminals = async () => {
			if (!options.terminals) return;
			try {
				terminalDaemonPids = await stopTerminalDaemon(organization.id);
			} catch (error) {
				throw new CLIError(
					`Failed to stop the terminal daemon: ${
						error instanceof Error ? error.message : "unknown error"
					}`,
				);
			}
		};
		const stopHost = async () => {
			if (!manifest || isForeignManifest(manifest)) return;
			try {
				await terminateProcess(manifest.pid);
			} catch (error) {
				throw new CLIError(
					`Failed to stop host service (pid ${manifest.pid}): ${
						error instanceof Error ? error.message : "unknown error"
					}`,
				);
			}
			removeManifestIfOwnedBy(organization.id, manifest.pid);
		};

		if (process.platform === "win32") {
			// Host first on Windows: process.kill is a hard terminate there, so
			// a daemon stopped first gets no drain and the still-running host
			// can respawn it. With the host gone the daemon cannot respawn,
			// and stopTerminalDaemon retries through its draining socket.
			await stopHost();
			await stopTerminals();
		} else {
			// Terminals first elsewhere: the daemon answers on its socket only
			// while the host that supervises it is up, and stopping the host
			// can take it down mid-probe.
			await stopTerminals();
			await stopHost();
		}

		if (!manifest && terminalDaemonPids.length === 0) {
			return {
				data: { running: false },
				message: `No host service running for ${organization.name}`,
			};
		}

		const stopped = [
			manifest ? "host service" : null,
			terminalDaemonPids.length > 0 ? "terminal daemon" : null,
		]
			.filter(Boolean)
			.join(" and ");
		return {
			data: {
				pid: manifest?.pid ?? null,
				terminalDaemonPids,
				organizationId: organization.id,
			},
			message: `Stopped ${stopped} for ${organization.name}`,
		};
	},
});
