import { collectProviderGarbage } from "@superset/agent-setup";
import { command } from "../../../lib/command";
import { homeOf, homeOption, runStore } from "../shared";

export default command({
	description:
		"Delete provider versions that no install, staged entry, or running chat lease holds any more",
	skipMiddleware: true,
	options: { home: homeOption() },
	run: async ({ options }) => {
		const result = await runStore(() =>
			collectProviderGarbage(homeOf(options)),
		);
		return {
			data: result,
			message: result.removed.length
				? `Deleted ${result.removed.length} unheld version folder${result.removed.length === 1 ? "" : "s"}.`
				: "Nothing to delete. Every version folder is held.",
		};
	},
});
