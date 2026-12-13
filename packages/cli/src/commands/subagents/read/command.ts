import { CLIError, number, string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { sessionWorkspaceOptions } from "../../../lib/sessions";
import {
	assertCursor,
	assertReadLimit,
	assertSessionId,
	assertWorkspaceId,
	backendFromHostClient,
	type SubagentCursor,
} from "../../../lib/subagents/client";
import { createCliToolContext } from "../../../lib/tool-context";

function parseBeforeCursor(
	value: string | undefined,
): SubagentCursor | undefined {
	if (value === undefined) return undefined;
	const invalid = () =>
		new CLIError(
			"Invalid --before cursor",
			'Pass the nextBefore value from a previous read as JSON, e.g. --before \'{"epoch":"EPOCH","seq":42}\'',
		);
	let json: unknown;
	try {
		json = JSON.parse(value);
	} catch {
		throw invalid();
	}
	if (!json || typeof json !== "object" || Array.isArray(json)) throw invalid();
	try {
		return assertCursor(json as SubagentCursor);
	} catch {
		throw invalid();
	}
}

export default command({
	description:
		"Read a subagent child session; permissions are handled by the host as for an ordinary session",
	options: {
		...sessionWorkspaceOptions,
		child: string().required().desc("Child session ID to read"),
		limit: number()
			.int()
			.min(1)
			.max(500)
			.desc("Maximum number of journal events to return (1-500, default 200)"),
		before: string().desc(
			"Return events older than this cursor: the JSON nextBefore value from a previous read",
		),
	},
	run: async ({ ctx, options }) => {
		const workspaceId = assertWorkspaceId(options.workspace);
		const childSessionId = assertSessionId("--child", options.child);
		const limit = assertReadLimit(options.limit ?? undefined);
		const before = parseBeforeCursor(options.before ?? undefined);
		const tools = createCliToolContext(ctx, {
			host: options.host ?? undefined,
			local: options.local ?? undefined,
		});
		const { target } = await tools.workspaceTarget(workspaceId);
		const backend = backendFromHostClient(target.client);
		const data = await backend.read({
			workspaceId,
			childSessionId,
			...(limit !== undefined ? { limit } : {}),
			...(before ? { before } : {}),
		});
		return { data, message: `Read subagent ${childSessionId}` };
	},
});
