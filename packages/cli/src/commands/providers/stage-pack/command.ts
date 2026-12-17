import path from "node:path";
import { stageProviderPack } from "@superset/agent-setup";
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
		"Stage a provider pack file made by providers pack, after its digest and signature check out",
	skipMiddleware: true,
	args: [positional("file").required().desc("Pack file from providers pack")],
	options: installOptions(),
	run: async ({ args, options }) => {
		const staged = await runStore(() =>
			stageProviderPack(path.resolve(args.file as string), {
				home: homeOf(options),
				trustLocal: Boolean(options.trustLocal),
			}),
		);
		const { message } = await stageAndMaybeInstall(staged, options);
		return { data: providerRow(staged, "staged"), message };
	},
});
