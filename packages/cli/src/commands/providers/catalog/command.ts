import { previewProviderCatalog } from "@superset/agent-setup";
import { positional, table } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { homeOf, homeOption, runStore } from "../shared";

export default command({
	description:
		"Verify a signed provider catalog against this machine's trust roots and list what it offers, without staging anything",
	skipMiddleware: true,
	args: [
		positional("source")
			.required()
			.desc("Catalog https URL or local catalog.json path"),
	],
	options: { home: homeOption() },
	display: (data) =>
		table(
			(data ?? []) as Record<string, unknown>[],
			["id", "version", "publisher", "digest"],
			["PROVIDER", "VERSION", "PUBLISHER", "DIGEST"],
			[24, 10, 16, 40],
		),
	run: async ({ args, options }) => {
		const catalog = await runStore(() =>
			previewProviderCatalog(args.source as string, {
				home: homeOf(options),
			}),
		);
		return {
			data: catalog.entries.map((entry) => ({
				id: entry.id,
				version: entry.version,
				publisher: entry.publisher ?? catalog.publisher,
				digest: entry.digest,
				pack: entry.pack,
				size: entry.size ?? null,
				trusted: catalog.trusted,
				expiresAt: catalog.expiresAt,
			})),
			message: catalog.trusted
				? `Catalog from ${catalog.publisher} verified against a local trust root. It expires ${catalog.expiresAt} and offers ${catalog.entries.length} version${catalog.entries.length === 1 ? "" : "s"}. Stage one: paradev providers stage-catalog <id> --catalog <source>`
				: `Catalog from ${catalog.publisher} is NOT trusted on this machine (key ${catalog.keyId}), so nothing can be staged from it yet. It expires ${catalog.expiresAt}. To trust it: paradev providers trust add ${catalog.publisher} --key <public-key.pem>`,
		};
	},
});
