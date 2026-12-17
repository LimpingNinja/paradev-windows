import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { SessionConfigOption } from "../../../packages/chat/src/protocol";
import type { ChatMcpServer } from "../../../packages/chat-runtime/src/harness/types";

export function commandId(): string {
	const bytes = randomBytes(16);
	bytes.writeUIntBE(Date.now(), 0, 6);
	bytes[6] = 0x70 | ((bytes[6] ?? 0) & 15);
	bytes[8] = 0x80 | ((bytes[8] ?? 0) & 63);
	return [
		bytes.subarray(0, 4),
		bytes.subarray(4, 6),
		bytes.subarray(6, 8),
		bytes.subarray(8, 10),
		bytes.subarray(10),
	]
		.map((b) => b.toString("hex"))
		.join("-");
}
export const record = z.record(z.string(), z.unknown());
export const session = z.object({
	sessionId: z.string().min(1),
	workspaceRoot: z.string().nullable(),
	activeTurnId: z.string().nullish(),
	modelId: z.string().nullish(),
	approvalMode: z.object({ mode: z.string() }).optional(),
	updatedAt: z.string().optional(),
	name: z.string().optional(),
	title: z.string().optional(),
	generatedName: z.string().optional(),
	firstUserPrompt: z.string().optional(),
});
export const opened = z.object({
	session,
	history: z
		.object({ mode: z.string(), items: z.array(record).nullish() })
		.optional(),
	pendingRequests: z
		.array(
			z.object({
				kind: z.string().optional(),
				approvalId: z.string().min(1).optional(),
			}),
		)
		.optional(),
});
export const modeApplied = z.object({
	commandId: z.string().min(1),
	status: z.literal("accepted"),
	applyOutcome: z.literal("completed"),
	effectiveMode: z.object({
		mode: z.string().min(1),
		lastCommandId: z.string().nullish(),
	}),
});
export const modeRead = z.object({
	session: z.object({
		sessionId: z.string().min(1),
		approvalMode: z.object({ mode: z.string().min(1) }).optional(),
	}),
});
export const catalog = z.object({
	models: z
		.array(
			z.object({
				modelId: z.string().min(1),
				displayLabel: z.string(),
				providerId: z.string().optional(),
				isDefault: z.boolean(),
				variants: z.array(z.string()).catch([]),
				defaultReasoningEffort: z.string().nullish(),
			}),
		)
		.min(1),
});
export type Model = z.infer<typeof catalog>["models"][number];
export const skills = z.object({
	skills: z.array(
		z.object({
			selector: z.string(),
			description: z.string(),
			argumentHint: z.string().optional(),
		}),
	),
});
export const tokens = z.object({
	inputTokens: z.number().nonnegative(),
	outputTokens: z.number().nonnegative(),
	cachedTokens: z.number().nonnegative(),
});
export const turnEnd = z.object({
	terminal: z.string(),
	usage: tokens.nullish(),
	error: z
		.object({
			message: z.string(),
			kind: z.string(),
			quota: z
				.object({ limitKind: z.string(), resetsAtMs: z.number() })
				.nullish(),
		})
		.nullish(),
});
export const roster = z.object({
	subagents: z.array(
		z.object({
			subagentId: z.string(),
			controlStatus: z.string(),
			name: z.string().optional(),
			agentPath: z.string(),
			objective: z.string().optional(),
			durationMs: z.number().optional(),
			resultReady: z.boolean(),
		}),
	),
});

type SessionMcpServerConfig =
	| {
			transport: "stdio";
			command: string;
			args: string[];
			env: Record<string, string>;
			mode: "optional";
	  }
	| {
			transport: "streamableHttp";
			url: string;
			headers: Record<string, string>;
			mode: "optional";
	  };

export function sessionMcpServers(
	servers: ChatMcpServer[],
): Record<string, SessionMcpServerConfig> | undefined {
	const mapped: Record<string, SessionMcpServerConfig> = {};
	for (const server of servers) {
		if ("command" in server)
			mapped[server.name] = {
				transport: "stdio",
				command: server.command,
				args: server.args,
				env: server.env,
				mode: "optional",
			};
		else if (server.type === "http")
			mapped[server.name] = {
				transport: "streamableHttp",
				url: server.url,
				headers: server.headers,
				mode: "optional",
			};
	}
	return Object.keys(mapped).length ? mapped : undefined;
}

export function modelOptions(
	models: Model[],
	modelId?: string,
	effortId?: string,
): SessionConfigOption[] {
	const current =
		models.find((model) => model.modelId === modelId) ??
		models.find((model) => model.isDefault);
	const options: SessionConfigOption[] = [
		{
			id: "model",
			category: "model",
			label: "Model",
			currentValue: modelId ?? current?.modelId,
			options: models.map((model) => ({
				id: model.modelId,
				label: model.displayLabel,
				...(model.variants.length
					? { efforts: model.variants.map((id) => ({ id, label: id })) }
					: {}),
			})),
		},
	];
	if (current?.variants.length)
		options.push({
			id: "thought_level",
			category: "thought_level",
			label: "Reasoning effort",
			currentValue: effortId ?? current.defaultReasoningEffort ?? undefined,
			options: current.variants.map((id) => ({ id, label: id })),
		});
	return options;
}
