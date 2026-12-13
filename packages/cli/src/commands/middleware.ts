import { moveLegacyAppHome } from "@superset/agent-setup/legacy-home-move";
import { middleware } from "@superset/cli-framework";
import { trackCommandInvoked } from "../lib/analytics";
import { resolveAuth } from "../lib/resolve-auth";

moveLegacyAppHome();

/** A host this spawns outlives the hour a borrowed host token lasts. */
const COMMANDS_NEEDING_OWN_LOGIN = new Set(["start"]);
// `subagents serve` is launched by the host for a local parent and proves
// itself to that host with the host manifest secret, not a user login.
const COMMANDS_RUNNING_SIGNED_OUT = new Set(["pages pull", "subagents serve"]);

export default middleware(async (opts) => {
	const options = opts.options as { apiKey?: string };
	const { config, api, bearer, authSource } = await resolveAuth(
		options.apiKey,
		{
			useHostToken: !COMMANDS_NEEDING_OWN_LOGIN.has(opts.commandPath[0] ?? ""),
			allowSignedOut: COMMANDS_RUNNING_SIGNED_OUT.has(
				opts.commandPath.join(" "),
			),
		},
	);

	if (authSource !== "signed_out") {
		trackCommandInvoked({
			api,
			commandPath: opts.commandPath,
			flags: Object.keys(opts.options).filter(
				(k) => opts.options[k] !== undefined,
			),
		});
	}

	return opts.next({
		ctx: { api, config, bearer, authSource },
	});
});
