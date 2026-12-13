import { revokeProviderDigest } from "@superset/agent-setup";
import { positional } from "@superset/cli-framework";
import { command } from "../../../../lib/command";
import { homeOf, homeOption, runStore } from "../../shared";

export default command({
	description:
		"Revoke one exact provider version by digest. It stops being offered for launch, even if a session pinned it",
	skipMiddleware: true,
	args: [
		positional("digest")
			.required()
			.desc("Full sha256 digest, from providers inspect"),
	],
	options: { home: homeOption() },
	run: async ({ args, options }) => {
		const digest = args.digest as string;
		await runStore(() => revokeProviderDigest(digest, homeOf(options)));
		return {
			data: { digest, revoked: true },
			message: `Revoked ${digest}. New chats cannot start with it.`,
		};
	},
});
