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
] as const;

const SCOPE_NOTE =
	"The workspace and parent session are bound by the host when it launches this server. Do not pass a workspace or parent id: tool arguments cannot change the scope. Send, read and stop first check the child against the bound parent's children on the host, so a child of another parent in the same workspace is refused.";

function stringProperty(description: string) {
	return { type: "string", description };
}

export const SUBAGENT_TOOLS = [
	{
		name: "subagents_create",
		description: `Create a cross-provider subagent as a real chat session under the bound parent session. Returns childSessionId, parentSessionId and parentItemId. Pass commandId to make a retry safe. ${SCOPE_NOTE}`,
		inputSchema: {
			type: "object",
			properties: {
				agent: stringProperty(
					"Chat-capable agent preset id (e.g. `claude`, `codex`) or HostAgentConfig instance UUID.",
				),
				prompt: stringProperty("Initial prompt for the subagent."),
				model: stringProperty("Model for this launch (agent-specific)."),
				effort: stringProperty(
					"Reasoning effort for this launch (agent-specific).",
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
		description: `Send a follow-up prompt to a child session of the bound parent. ${SCOPE_NOTE}`,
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

export function createSubagentsServer(scoped: ScopedSubagentBackend): Server {
	const server = new Server(
		{ name: "paradev-subagents", version: "1.0.0" },
		{ capabilities: { tools: {} } },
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
