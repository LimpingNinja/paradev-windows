import fs from "node:fs";
import path from "node:path";
import { addTrustRoot } from "@superset/agent-setup";
import { CLIError, positional, string } from "@superset/cli-framework";
import { command } from "../../../../lib/command";
import { homeOf, homeOption, runStore } from "../../shared";

export default command({
	description:
		"Trust a publisher's public key on this machine, so its signed packages and catalogs can be staged. This is the owner approval for that publisher",
	skipMiddleware: true,
	args: [
		positional("publisher")
			.required()
			.desc("Publisher name from the provider manifest, such as paradev"),
	],
	options: {
		key: string().desc("Ed25519 public key PEM file"),
		home: homeOption(),
	},
	run: async ({ args, options }) => {
		const key = options.key as string | undefined;
		if (!key) throw new CLIError("--key is required.");
		const added = await runStore(() =>
			addTrustRoot(
				{
					publisher: args.publisher as string,
					publicKeyPem: fs.readFileSync(path.resolve(key), "utf8"),
				},
				homeOf(options),
			),
		);
		return {
			data: { publisher: added.publisher, keyId: added.keyId },
			message: `Trusting ${added.publisher} key ${added.keyId} on this machine. Signed packages from this publisher can now be staged, but each still needs an install step.`,
		};
	},
});
