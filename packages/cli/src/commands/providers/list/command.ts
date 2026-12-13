import { listProviderCatalog, readProviderStore } from "@superset/agent-setup";
import { boolean, table } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { homeOf, homeOption, providerRow, runStore } from "../shared";

export default command({
	description:
		"List installed chat providers on this machine, or staged versions too with --available",
	skipMiddleware: true,
	options: {
		available: boolean().desc(
			"Also list verified staged versions that are not active yet",
		),
		home: homeOption(),
	},
	display: (data) =>
		table(
			(data ?? []) as Record<string, unknown>[],
			["id", "version", "publisher", "status", "digest"],
			["PROVIDER", "VERSION", "PUBLISHER", "STATUS", "DIGEST"],
			[24, 10, 16, 12, 40],
		),
	run: async ({ options }) => {
		const home = homeOf(options);
		const rows = await runStore(() => {
			const installed = readProviderStore(home).map((provider) =>
				providerRow(provider, provider.enabled ? "installed" : "disabled"),
			);
			if (!options.available) return installed;
			return [
				...installed,
				...listProviderCatalog(home).map((provider) =>
					providerRow(provider, "staged"),
				),
			];
		});
		return {
			data: rows,
			message: rows.length
				? `${rows.length} provider version${rows.length === 1 ? "" : "s"}.`
				: "No providers installed. Stage one: paradev providers stage <folder> --trust-local",
		};
	},
});
