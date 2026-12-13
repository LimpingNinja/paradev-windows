import { positional } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { resolveOrganizationId } from "../../../lib/config";
import { runMcpServe } from "../../../lib/plugins/mcp-serve";

export default command({
	description:
		"Serve a connected plugin's tools over stdio MCP (for an agent host)",
	// Runnable but unlisted, like auth mcp-headers: a host launches this from
	// the bundled executable, a person never types it. Public, or an agent
	// without the internal audience could not reach it at all.
	audience: "public",
	hidden: true,
	args: [
		positional("server")
			.required()
			.desc("Managed plugin MCP server name from `paradev plugins list`"),
	],
	options: {},
	// Stdout carries JSON-RPC only: run resolves when the host hangs up and
	// returns nothing, so the framework prints nothing after it.
	run: async ({ ctx, args, signal }) => {
		await runMcpServe({
			server: args.server as string,
			auth: {
				bearer: ctx.bearer,
				organizationId: resolveOrganizationId(ctx.config),
			},
			signal,
		});
		return undefined;
	},
});
