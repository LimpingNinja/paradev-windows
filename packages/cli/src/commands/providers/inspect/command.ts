import { listProviderVersions } from "@superset/agent-setup";
import { CLIError, positional, table } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { homeOf, homeOption, runStore } from "../shared";

export default command({
	description:
		"Show every version of a provider on this machine: state, source, and whether a running chat holds it",
	skipMiddleware: true,
	args: [positional("id").desc("Provider id (default: every provider)")],
	options: { home: homeOption() },
	display: (data) =>
		table(
			(data ?? []) as Record<string, unknown>[],
			["id", "version", "state", "source", "leased", "digest"],
			["PROVIDER", "VERSION", "STATE", "SOURCE", "LEASED", "DIGEST"],
			[24, 10, 10, 10, 8, 40],
		),
	run: async ({ args, options }) => {
		const id = args.id as string | undefined;
		const versions = await runStore(() =>
			listProviderVersions(homeOf(options)),
		);
		const rows = versions
			.filter((v) => !id || v.manifest.id === id)
			.map((v) => ({
				id: v.manifest.id,
				version: v.manifest.version,
				publisher: v.manifest.publisher,
				harness: v.manifest.harness,
				state: v.state,
				source: v.source,
				enabled: v.enabled,
				leased: v.leased,
				digest: v.digest,
				directory: v.directory,
				stagedAt: v.stagedAt,
				lastActivatedAt: v.lastActivatedAt ?? null,
				keyId: v.keyId ?? null,
			}));
		if (id && rows.length === 0) {
			throw new CLIError(
				`Provider "${id}" is not on this machine.`,
				"Run: paradev providers list --available",
			);
		}
		return {
			data: rows,
			message: `${rows.length} version${rows.length === 1 ? "" : "s"}.`,
		};
	},
});
