import type { Readable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
	CallToolRequestSchema,
	type CallToolResult,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { CLIError } from "@superset/cli-framework";
import { AGENT_MODEL_GUIDANCE } from "@superset/tools/operations/agents/models";
import { AGENT_PROFILE_GUIDANCE } from "@superset/tools/operations/agents/profiles";
import {
	assertAgent,
	assertPrompt,
	assertSessionId,
	createScopedBackend,
	type ScopedSubagentBackend,
	type SubagentBackend,
	type SubagentCursor,
	type SubagentScope,
} from "./client";

export const SUBAGENT_TOOL_NAMES = [
	"subagents_create",
	"subagents_list",
	"subagents_send",
	"subagents_stop",
	"subagents_read",
	"subagents_profiles",
	"subagents_models",
] as const;

const SCOPE_NOTE =
	"Workspace and parent are host-bound. Arguments cannot change them. Send, read and stop refuse another parent's child.";

export const SUBAGENT_INSTRUCTIONS =
	"Use subagents_create directly with known exact values. Call subagents_profiles with {} once only when the configuration is unclear. Call subagents_models once only when a model or effort name is unresolved. Treat an unknown catalog as unverified. Reuse known answers. Keep one stable commandId per intent. Keep childSessionId for follow-ups. Wait for the completion notice and do not poll. Report unavailable tools or choices plainly. Never silently switch provider, workspace, session kind or permissions. Never fall back to shell help, a new workspace, a terminal or a standalone session.";

function stringProperty(description: string) {
	return { type: "string", description };
}

export const SUBAGENT_TOOLS = [
	{
		name: "subagents_create",
		description: `Create a cross-provider subagent as a real chat session under the bound parent session. Returns childSessionId, parentSessionId and parentItemId. Use known exact agent, model, effort and mode values directly. Only when the configuration is unclear, pick an agent UUID with subagents_profiles, and only when a model or effort name is unresolved, look it up once with subagents_models. Pass one stable commandId per intent to make a retry safe, then wait for the completion notice instead of polling. ${SCOPE_NOTE}`,
		inputSchema: {
			type: "object",
			properties: {
				agent: stringProperty(
					"Chat-capable agent preset id (e.g. `claude`, `codex`) or HostAgentConfig instance UUID. Prefer an agent UUID from subagents_profiles; a preset id resolves to its default row.",
				),
				prompt: stringProperty("Initial prompt for the subagent."),
				model: stringProperty(
					"Exact model id for this launch (agent-specific); omit it for the agent default. If the exact id is unknown, check subagents_models.",
				),
				effort: stringProperty(
					"Exact reasoning effort id for the chosen model (agent-specific); omit it for the agent default. If the exact id is unknown, check subagents_models.",
				),
				mode: stringProperty(
					"Launch mode for this chat session (agent-specific).",
				),
				title: stringProperty("Title for the child session."),
				commandId: stringProperty(
					"Idempotency key. Reuse the same value only to retry the same create.",
				),
			},
			required: ["agent", "prompt"],
			additionalProperties: false,
		},
	},
	{
		name: "subagents_list",
		description: `List the subagents of the bound parent session with childSessionId, parentItemId, title, agent and status. ${SCOPE_NOTE}`,
		inputSchema: {
			type: "object",
			properties: {},
			required: [],
			additionalProperties: false,
		},
	},
	{
		name: "subagents_send",
		description: `Send a follow-up prompt to a child session of the bound parent. If the child is busy the prompt queues for its next turn; it never steers or interrupts a running turn. ${SCOPE_NOTE}`,
		inputSchema: {
			type: "object",
			properties: {
				childSessionId: stringProperty(
					"Child session id from subagents_create or subagents_list.",
				),
				prompt: stringProperty("Prompt to send to the child session."),
				commandId: stringProperty(
					"Optional UUID for this prompt. Omit it and the host makes one.",
				),
			},
			required: ["childSessionId", "prompt"],
			additionalProperties: false,
		},
	},
	{
		name: "subagents_stop",
		description: `Stop a running child session of the bound parent. Its history stays readable. ${SCOPE_NOTE}`,
		inputSchema: {
			type: "object",
			properties: {
				childSessionId: stringProperty(
					"Child session id from subagents_create or subagents_list.",
				),
			},
			required: ["childSessionId"],
			additionalProperties: false,
		},
	},
	{
		name: "subagents_read",
		description: `Read a child session of the bound parent. Permissions are handled by the host as for an ordinary session. ${SCOPE_NOTE}`,
		inputSchema: {
			type: "object",
			properties: {
				childSessionId: stringProperty(
					"Child session id from subagents_create or subagents_list.",
				),
				limit: {
					type: "integer",
					minimum: 1,
					maximum: 500,
					description:
						"Maximum number of journal events to return (1-500, default 200).",
				},
				before: {
					type: "object",
					properties: {
						epoch: { type: "string" },
						seq: { type: "integer", minimum: 0 },
					},
					required: ["epoch", "seq"],
					additionalProperties: false,
					description:
						"Return events older than this cursor: the nextBefore value of a previous read.",
				},
			},
			required: ["childSessionId"],
			additionalProperties: false,
		},
	},
	{
		name: "subagents_profiles",
		description: `List redacted chat launch choices for this host. ${AGENT_PROFILE_GUIDANCE} Call with {} only when the configuration is unclear, then create with the returned agent UUID.`,
		inputSchema: {
			type: "object",
			properties: {},
			required: [],
			additionalProperties: false,
		},
	},
	{
		name: "subagents_models",
		description: `List chat models and effort IDs in the bound workspace. ${AGENT_MODEL_GUIDANCE} Call once per agent only when a model or effort name is unresolved.`,
		inputSchema: {
			type: "object",
			properties: {
				agent: stringProperty(
					"Chat-capable agent preset id or HostAgentConfig instance UUID, as for subagents_create.",
				),
				query: stringProperty(
					"Optional case-insensitive substring filter over model id and label, for long lists.",
				),
			},
			required: ["agent"],
			additionalProperties: false,
		},
	},
] as const;

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function optionalString(
	args: Record<string, unknown>,
	key: string,
): string | undefined {
	const value = args[key];
	return typeof value === "string" && value ? value : undefined;
}

function requiredString(args: Record<string, unknown>, key: string): string {
	const value = args[key];
	return typeof value === "string" ? value : "";
}

function optionalLimit(args: Record<string, unknown>): number | undefined {
	const value = args.limit;
	if (value === undefined) return undefined;
	if (typeof value !== "number") {
		throw new CLIError("Invalid limit", "Pass a limit from 1 to 500");
	}
	return value;
}

function optionalCursor(
	args: Record<string, unknown>,
): SubagentCursor | undefined {
	const value = args.before;
	if (value === undefined) return undefined;
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new CLIError(
			"Invalid before cursor",
			'Pass the nextBefore value from a previous read, e.g. {"epoch":"EPOCH","seq":42}',
		);
	}
	const record = value as Record<string, unknown>;
	return {
		epoch: record.epoch as string,
		seq: record.seq as number,
	};
}

function toCallToolResult(result: unknown): CallToolResult {
	const text = JSON.stringify(result, null, 2) ?? "null";
	const structuredContent =
		result && typeof result === "object" && !Array.isArray(result)
			? (result as Record<string, unknown>)
			: { result };
	return {
		content: [{ type: "text", text }],
		structuredContent,
	};
}

function toErrorResult(error: unknown): CallToolResult {
	const message = error instanceof Error ? error.message : String(error);
	return {
		content: [{ type: "text", text: message }],
		isError: true,
	};
}

function assertOnlyKeys(
	tool: string,
	args: Record<string, unknown>,
	allowed: readonly string[],
	hint: string,
): void {
	const extra = Object.keys(args).filter((key) => !allowed.includes(key));
	if (extra.length) {
		throw new CLIError(
			`Unsupported field${extra.length > 1 ? "s" : ""} for ${tool}: ${extra.join(", ")}`,
			hint,
		);
	}
}

export function createSubagentsServer(scoped: ScopedSubagentBackend): Server {
	const server = new Server(
		{ name: "paradev-subagents", version: "1.0.0" },
		{ capabilities: { tools: {} }, instructions: SUBAGENT_INSTRUCTIONS },
	);
	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: SUBAGENT_TOOLS.map((tool) => ({ ...tool })),
	}));
	server.setRequestHandler(CallToolRequestSchema, async (request) => {
		const args = asRecord(request.params.arguments);
		try {
			switch (request.params.name) {
				case "subagents_create":
					return toCallToolResult(
						await scoped.create({
							agent: assertAgent(requiredString(args, "agent") || undefined),
							prompt: assertPrompt(requiredString(args, "prompt") || undefined),
							model: optionalString(args, "model"),
							effort: optionalString(args, "effort"),
							mode: optionalString(args, "mode"),
							title: optionalString(args, "title"),
							commandId: optionalString(args, "commandId"),
						}),
					);
				case "subagents_list":
					return toCallToolResult({ items: await scoped.list() });
				case "subagents_send":
					return toCallToolResult(
						await scoped.send({
							childSessionId: assertSessionId(
								"childSessionId",
								requiredString(args, "childSessionId") || undefined,
							),
							prompt: assertPrompt(requiredString(args, "prompt") || undefined),
							commandId: optionalString(args, "commandId"),
						}),
					);
				case "subagents_stop":
					return toCallToolResult(
						await scoped.stop({
							childSessionId: assertSessionId(
								"childSessionId",
								requiredString(args, "childSessionId") || undefined,
							),
						}),
					);
				case "subagents_read":
					return toCallToolResult(
						await scoped.read({
							childSessionId: assertSessionId(
								"childSessionId",
								requiredString(args, "childSessionId") || undefined,
							),
							limit: optionalLimit(args),
							before: optionalCursor(args),
						}),
					);
				case "subagents_profiles":
					assertOnlyKeys(
						"subagents_profiles",
						args,
						[],
						"Pass {} only. The workspace and host come from the bound scope",
					);
					return toCallToolResult(await scoped.profiles());
				case "subagents_models": {
					assertOnlyKeys(
						"subagents_models",
						args,
						["agent", "query"],
						"Pass only agent and an optional query. The workspace and host come from the bound scope",
					);
					if (args.query !== undefined && typeof args.query !== "string") {
						throw new CLIError(
							"Invalid query",
							"Pass query as a string, or omit it",
						);
					}
					return toCallToolResult(
						await scoped.models({
							agent: assertAgent(requiredString(args, "agent") || undefined),
							query: typeof args.query === "string" ? args.query : undefined,
						}),
					);
				}
				default:
					return toErrorResult(
						new Error(`Unknown tool: ${request.params.name}`),
					);
			}
		} catch (error) {
			return toErrorResult(error);
		}
	});
	return server;
}

function waitForClose(
	server: Server,
	eofSource: Readable | undefined,
	signal: AbortSignal | undefined,
): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			eofSource?.off("end", done);
			eofSource?.off("close", done);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		server.onclose = done;
		if (eofSource?.readableEnded || eofSource?.destroyed || signal?.aborted) {
			done();
			return;
		}
		eofSource?.once("end", done);
		eofSource?.once("close", done);
		signal?.addEventListener("abort", done, { once: true });
	});
}

export async function runSubagentsServe(opts: {
	scope: SubagentScope;
	backend: SubagentBackend;
	transport?: Transport;
	eofSource?: Readable;
	signal?: AbortSignal;
}): Promise<void> {
	const scoped = createScopedBackend(opts.backend, opts.scope);
	const server = createSubagentsServer(scoped);
	const transport = opts.transport ?? new StdioServerTransport();
	const eofSource =
		opts.eofSource ?? (opts.transport ? undefined : process.stdin);
	try {
		await server.connect(transport);
		await waitForClose(server, eofSource, opts.signal);
	} finally {
		await server.close().catch(() => {});
	}
}
