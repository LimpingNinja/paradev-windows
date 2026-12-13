import { stageProviderFromCatalog } from "@superset/agent-setup";
import { CLIError, positional, string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import {
	homeOf,
	installOptions,
	providerRow,
	runStore,
	stageAndMaybeInstall,
} from "../shared";

export default command({
	description:
		"Download one provider from a signed catalog (https URL, file, or offline bundle folder) and stage it after verification",
	skipMiddleware: true,
	args: [positional("id").required().desc("Provider id named in the catalog")],
	options: {
		...installOptions(),
		catalog: string().desc(
			"Catalog https URL or local catalog.json path. The catalog and the pack must both verify against a local trust root",
		),
		version: string().desc("Catalog version to stage (default: newest)"),
		digest: string().desc("Catalog digest to stage"),
	},
	run: async ({ args, options }) => {
		const catalog = options.catalog as string | undefined;
		if (!catalog) {
			throw new CLIError("--catalog is required.");
		}
		if (options.trustLocal) {
			throw new CLIError(
				"Catalog providers must be signed, so --trust-local does not apply. Add the publisher key: paradev providers trust add <publisher> --key <public-key.pem>",
			);
		}
		const staged = await runStore(() =>
			stageProviderFromCatalog(
				{
					catalog,
					id: args.id as string,
					version: options.version as string | undefined,
					digest: options.digest as string | undefined,
				},
				{ home: homeOf(options) },
			),
		);
		const { message } = await stageAndMaybeInstall(staged, options);
		return { data: providerRow(staged, "staged"), message };
	},
});
