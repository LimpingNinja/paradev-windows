import path from "node:path";
import { stageProvider } from "@superset/agent-setup";
import { positional } from "@superset/cli-framework";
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
		"Copy a provider folder (provider.json plus worker.mjs) into this machine's immutable store without running it",
	skipMiddleware: true,
	args: [
		positional("path")
			.required()
			.desc("Provider folder that holds provider.json"),
	],
	options: installOptions(),
	run: async ({ args, options }) => {
		const staged = await runStore(() =>
			stageProvider(path.resolve(args.path as string), {
				home: homeOf(options),
				trustLocal: Boolean(options.trustLocal),
			}),
		);
		const { message } = await stageAndMaybeInstall(staged, options);
		return { data: providerRow(staged, "staged"), message };
	},
});
