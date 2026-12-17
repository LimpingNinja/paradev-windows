import { removeTrustRoot } from "@superset/agent-setup";
import { CLIError, positional, string } from "@superset/cli-framework";
import { command } from "../../../../lib/command";
import { homeOf, homeOption, runStore } from "../../shared";

export default command({
	description:
		"Stop trusting a publisher key. Its signed versions no longer appear as installed or staged",
	skipMiddleware: true,
	args: [positional("publisher").required().desc("Publisher name")],
	options: {
		keyId: string().desc("Key id from providers trust list"),
		home: homeOption(),
	},
	run: async ({ args, options }) => {
		const keyId = options.keyId as string | undefined;
		if (!keyId) throw new CLIError("--key-id is required.");
		await runStore(() =>
			removeTrustRoot(
				{ publisher: args.publisher as string, keyId },
				homeOf(options),
			),
		);
		return {
			data: { publisher: args.publisher, keyId, removed: true },
			message: `Stopped trusting ${args.publisher as string} key ${keyId}.`,
		};
	},
});
