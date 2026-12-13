import { readTrustRoots } from "@superset/agent-setup";
import { table } from "@superset/cli-framework";
import { command } from "../../../../lib/command";
import { homeOf, homeOption, runStore } from "../../shared";

export default command({
	description:
		"List the publisher keys this machine trusts for signed providers, plus revoked digests",
	skipMiddleware: true,
	options: { home: homeOption() },
	display: (data) =>
		table(
			((data as { keys?: Record<string, unknown>[] })?.keys ?? []) as Record<
				string,
				unknown
			>[],
			["publisher", "keyId", "addedAt"],
			["PUBLISHER", "KEY", "ADDED"],
			[20, 44, 24],
		),
	run: async ({ options }) => {
		const roots = await runStore(() => readTrustRoots(homeOf(options)));
		return {
			data: {
				keys: roots.keys.map((k) => ({
					publisher: k.publisher,
					keyId: k.keyId,
					addedAt: k.addedAt,
				})),
				revokedDigests: roots.revokedDigests,
				revokedKeyIds: roots.revokedKeyIds,
			},
			message: roots.keys.length
				? `${roots.keys.length} trust root${roots.keys.length === 1 ? "" : "s"}, ${roots.revokedDigests.length} revoked digest${roots.revokedDigests.length === 1 ? "" : "s"}.`
				: "No trust roots yet, so signed catalog providers cannot be staged. Add one: paradev providers trust add <publisher> --key <public-key.pem>",
		};
	},
});
