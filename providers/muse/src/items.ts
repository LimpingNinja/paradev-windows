import { isAbsolute, relative } from "node:path";
import { z } from "zod";
import type {
	AgentMessage,
	Item,
	ItemAttachment,
	Notice,
	Plan,
	Reasoning,
	SubagentStatus,
	ToolCall,
	ToolContent,
	ToolKind,
	UserMessage,
} from "../../../packages/chat/src/protocol";
import { isHiddenText } from "../../../packages/chat/src/protocol";
import type { AdapterEvent } from "../../../packages/chat-runtime/src/harness/types";

export const MUSE_ITEM_METHODS = [
	"item/started",
	"item/updated",
	"item/delta",
	"item/completed",
] as const;
export type MuseItemMethod = (typeof MUSE_ITEM_METHODS)[number];

export type MuseItemsOptions = {
	now?: () => number;
	/** The session workspace, used to show file paths relative to it. */
	cwd?: string;
	/** Prefix for emitted item ids, when mapping a child session into its parent. */
	idPrefix?: string;
	/** The item that owns this session's items, when mapping a child session. */
	parentItemId?: string;
	/** Emit user messages. Main sessions get theirs from the caller, so this is for child sessions and history import. */
	userMessages?: boolean;
};

const outputRefSchema = z.looseObject({
	id: z.string(),
	uri: z.string().optional(),
	kind: z.string().optional(),
	byteLen: z.number().optional(),
	mediaType: z.string().optional(),
	path: z.string().optional(),
	digest: z.string().optional(),
	availability: z.string().optional(),
});

const patchSummarySchema = z.looseObject({
	files: z.number(),
	added: z.number(),
	removed: z.number(),
});

const subagentResultSchema = z.looseObject({
	summary: z.string(),
	text: z.string().optional(),
	errorKind: z.string().optional(),
	drained: z.boolean().optional(),
	superseded: z.boolean().optional(),
	artifactRefs: z.array(z.string()).optional(),
	evidenceRefs: z.array(z.string()).optional(),
	structuredData: z.record(z.string(), z.unknown()).optional(),
});

const tokenUsageSchema = z.looseObject({
	inputTokens: z.number().optional(),
	outputTokens: z.number().optional(),
	cachedTokens: z.number().optional(),
	reasoningTokens: z.number().optional(),
	cacheReadTokens: z.number().optional(),
	cacheWriteTokens: z.number().optional(),
});

export type MuseTokenUsage = z.infer<typeof tokenUsageSchema>;

const workflowChildSchema = z.looseObject({
	childId: z.string(),
	attempt: z.number(),
	status: z.string(),
	terminal: z.string().optional(),
	label: z.string().optional(),
	phase: z.string().optional(),
	modelId: z.string().optional(),
	failureKind: z.string().optional(),
	failureReason: z.string().optional(),
	resultRef: z.string().optional(),
	durationMs: z.number().optional(),
	usage: tokenUsageSchema.optional(),
});

const backgroundTerminalSchema = z.looseObject({
	command: z.string(),
	output: z.string(),
	outputTruncated: z.boolean().optional(),
	terminalStatus: z.string(),
	toolCallId: z.string(),
	exitCode: z.number().optional(),
	reason: z.string().optional(),
});

const bodyCompletionSchema = z.looseObject({
	correlation: z.string(),
	originCallId: z.string().optional(),
	receipt: z.boolean().optional(),
	resultSummary: z.string(),
	status: z.string(),
});

const displayLabelSchema = z.looseObject({
	active: z.string(),
	done: z.string(),
	neutral: z.string(),
});

const modelContentSchema = z.looseObject({
	type: z.string(),
	mediaType: z.string(),
	path: z.string(),
	sourceToolName: z.string().optional(),
	width: z.number().optional(),
	height: z.number().optional(),
	outputRef: outputRefSchema.optional().catch(undefined),
});

/** The parts of one MSP view item (`muse serve`, stable schema 1.4.28) this mapping reads. */
export const museItemSchema = z.looseObject({
	itemId: z.string().min(1),
	kind: z.string().min(1),
	status: z.string().min(1),
	revision: z.number(),
	turnId: z.string().nullish(),
	recordedAt: z.string().optional(),
	text: z.string().optional(),
	displayText: z.string().optional(),
	summary: z.array(z.string()).optional(),
	messagePhase: z.string().optional(),
	cutOff: z.boolean().optional(),
	commandId: z.string().optional(),
	retracted: z.boolean().optional(),
	steered: z.boolean().optional(),
	attachments: z
		.array(
			z.looseObject({
				attachmentId: z.string().optional(),
				type: z.string(),
				mediaType: z.string(),
				width: z.number().optional(),
				height: z.number().optional(),
			}),
		)
		.optional()
		.catch(undefined),
	tool: z.string().optional(),
	args: z.string().optional(),
	callId: z.string().optional(),
	approvalId: z.string().optional(),
	visibleOutput: z.string().optional(),
	truncated: z.boolean().optional(),
	failureKind: z.string().optional(),
	failureReason: z.string().optional(),
	fallbackText: z.string().optional(),
	durationMs: z.number().optional(),
	workId: z.string().optional(),
	displayLabel: displayLabelSchema.optional().catch(undefined),
	bashTitle: z.string().optional(),
	statusLine: z.string().optional(),
	held: z.boolean().optional(),
	heldFor: z.unknown().optional(),
	releaseCause: z.string().optional(),
	background: z.boolean().optional(),
	backgroundInitiator: z.string().optional(),
	backgroundTarget: z.unknown().optional(),
	outputRef: outputRefSchema.optional().catch(undefined),
	patchRef: outputRefSchema.optional().catch(undefined),
	patchSummary: patchSummarySchema.optional().catch(undefined),
	toolReceipt: z.unknown().optional(),
	modelVisibleContent: z.array(modelContentSchema).optional().catch(undefined),
	commandText: z.string().optional(),
	exitCode: z.number().optional(),
	exitSignal: z.number().optional(),
	subagentId: z.string().optional(),
	childSessionId: z.string().optional(),
	parentSubagentId: z.string().optional(),
	agentPath: z.string().optional(),
	role: z.string().optional(),
	objective: z.string().optional(),
	depth: z.number().optional(),
	controlStatus: z.string().optional(),
	inputPhase: z.string().optional(),
	result: subagentResultSchema.optional().catch(undefined),
	resultStatus: z.string().optional(),
	usage: tokenUsageSchema.optional().catch(undefined),
	workflowRunId: z.string().optional(),
	resumeFromRunId: z.string().optional(),
	entryId: z.string().optional(),
	scriptId: z.string().optional(),
	declaredPhase: z.string().optional(),
	finalSummary: z.string().optional(),
	message: z.string().optional(),
	paused: z.boolean().optional(),
	stopAvailable: z.boolean().optional(),
	tokenBudget: z.looseObject({ total: z.number() }).optional().catch(undefined),
	children: z.array(workflowChildSchema).optional().catch(undefined),
	childPromptRefs: z.array(outputRefSchema).optional().catch(undefined),
	reminderAgentId: z.string().optional(),
	sideSessionId: z.string().optional(),
	outcome: z.string().optional(),
	reason: z.string().optional(),
	tokensBefore: z.number().optional(),
	tokensAfter: z.number().optional(),
	event: z.string().optional(),
	hookKey: z.string().optional(),
	label: z.string().optional(),
	runStatus: z.string().optional(),
	monitorId: z.string().optional(),
	monitorDescription: z.string().optional(),
	noticeKind: z.string().optional(),
	noticeOrigin: z.string().optional(),
	noticeSeverity: z.string().optional(),
	jobId: z.string().optional(),
	damagedRange: z
		.looseObject({
			missingRecords: z.number().optional(),
			unreadableLines: z.number().optional(),
			lastGoodTurnId: z.string().optional(),
		})
		.optional()
		.catch(undefined),
	earlierHistory: z
		.looseObject({
			messages: z.array(z.looseObject({ role: z.string(), text: z.string() })),
		})
		.optional()
		.catch(undefined),
	peerMessage: z
		.looseObject({
			body: z.string(),
			senderLabel: z.string(),
			senderSessionId: z.string().optional(),
			remote: z.boolean().optional(),
		})
		.optional()
		.catch(undefined),
	backgroundTerminalCompletion: backgroundTerminalSchema
		.optional()
		.catch(undefined),
	bodyCompletion: bodyCompletionSchema.optional().catch(undefined),
});
export type MuseItem = z.infer<typeof museItemSchema>;

const itemParamsSchema = z.looseObject({
	item: museItemSchema,
	sessionId: z.string().optional(),
	viewCursor: z.string().optional(),
});

const deltaParamsSchema = z.looseObject({
	itemId: z.string().min(1),
	delta: z.string(),
	field: z.string().optional(),
	sessionId: z.string().optional(),
	viewCursor: z.string().optional(),
});

export type MuseSubagentIds = {
	subagentId?: string;
	childSessionId?: string;
};

type Tracked = {
	revision: number;
	paradevId: string;
	wireKind: string;
	startedAtMs: number;
	turnId?: string;
	parentItemId?: string;
	text: string;
	summary: string[];
	summaryPart: number;
	output: string;
	terminal: boolean;
	dropped: boolean;
	lastItem?: Item;
	subagentIds?: MuseSubagentIds;
};

function recordedMs(recordedAt: string | undefined): number | undefined {
	if (!recordedAt) return undefined;
	const parsed = Date.parse(recordedAt);
	return Number.isFinite(parsed) ? parsed : undefined;
}

function parseArgs(args: string | undefined): unknown {
	if (args === undefined || args === "") return undefined;
	try {
		return JSON.parse(args) as unknown;
	} catch {
		return args;
	}
}

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function fieldText(record: Record<string, unknown>, key: string): string {
	const value = record[key];
	return typeof value === "string" ? value : "";
}

function firstLine(text: string): string {
	const line = text.split(/\r?\n/, 1)[0] ?? "";
	return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

function mergeText(
	wire: string | undefined,
	accumulated: string,
	terminal: boolean,
): string {
	if (wire === undefined) return accumulated;
	if (terminal) return wire !== "" ? wire : accumulated;
	if (wire.startsWith(accumulated)) return wire;
	if (accumulated.startsWith(wire) && accumulated !== "") return accumulated;
	return wire !== "" ? wire : accumulated;
}

function toolStatus(item: MuseItem, terminal: boolean): ToolCall["status"] {
	if (!terminal) return "running";
	switch (item.status) {
		case "completed":
			return "completed";
		case "failed":
		case "timedOut":
			return "failed";
		case "cancelled":
			return "canceled";
		case "rejected":
			return "declined";
		case "inProgress":
			return "completed";
		default:
			return item.failureReason ? "failed" : "completed";
	}
}

function statusWordToTool(
	status: string,
	hasFailure: boolean,
): ToolCall["status"] {
	switch (status) {
		case "completed":
			return "completed";
		case "cancelled":
			return "canceled";
		case "rejected":
			return "declined";
		case "failed":
		case "timedOut":
			return "failed";
		default:
			return hasFailure ? "failed" : "completed";
	}
}

function subagentStatus(item: MuseItem, terminal: boolean): SubagentStatus {
	if (!terminal) return "running";
	switch (item.status) {
		case "failed":
		case "timedOut":
			return "failed";
		case "cancelled":
		case "rejected":
			return "stopped";
		default:
			return item.result?.errorKind ? "failed" : "idle";
	}
}

const SHELL_TOOLS = new Set(["powershell", "shell", "bash", "terminal"]);
const READ_TOOLS = new Set(["read_file", "read", "read_memory"]);
const EDIT_TOOLS = new Set(["edit_file", "edit", "edit_memory"]);
const WRITE_TOOLS = new Set(["write_file", "write"]);
const SEARCH_TOOLS = new Set(["search", "grep", "glob", "find", "web_search"]);
const FETCH_TOOLS = new Set(["web_fetch", "fetch"]);

type McpName = { server: string; tool: string };

function mcpNameOf(tool: string): McpName | undefined {
	if (tool.startsWith("mcp__")) {
		const rest = tool.slice("mcp__".length);
		const split = rest.indexOf("__");
		if (split > 0) {
			return { server: rest.slice(0, split), tool: rest.slice(split + 2) };
		}
		const dot = rest.indexOf(".");
		if (dot > 0) {
			return { server: rest.slice(0, dot), tool: rest.slice(dot + 1) };
		}
		return undefined;
	}
	if (tool.startsWith("mcp.")) {
		const rest = tool.slice("mcp.".length);
		const dot = rest.lastIndexOf(".");
		if (dot > 0) {
			return { server: rest.slice(0, dot), tool: rest.slice(dot + 1) };
		}
	}
	return undefined;
}

function baseToolName(tool: string): string {
	const lower = tool.toLowerCase();
	const dot = lower.lastIndexOf(".");
	return dot >= 0 ? lower.slice(dot + 1) : lower;
}

function defined<T extends Record<string, unknown>>(value: T): T {
	return Object.fromEntries(
		Object.entries(value).filter(([, entry]) => entry !== undefined),
	) as T;
}

/**
 * Maps one MSP session's `item/*` notifications to chat items and deltas.
 * Keep one instance for the session: it holds item revisions, streamed text,
 * and child links. Call `reset` before reuse for another session.
 */
export class MuseItems {
	private readonly items = new Map<string, Tracked>();
	private readonly byCallId = new Map<string, string>();
	private readonly bySubagentId = new Map<string, string>();
	private readonly byChildSession = new Map<string, string>();
	private readonly byWorkflowRun = new Map<string, string>();
	private lastStartMs = Number.NEGATIVE_INFINITY;

	constructor(private readonly options: MuseItemsOptions = {}) {}

	reset(): void {
		this.items.clear();
		this.byCallId.clear();
		this.bySubagentId.clear();
		this.byChildSession.clear();
		this.byWorkflowRun.clear();
		this.lastStartMs = Number.NEGATIVE_INFINITY;
	}

	/** Child ids for a subagent item this instance emitted, by emitted item id. */
	childOf(itemId: string): MuseSubagentIds | undefined {
		for (const tracked of this.items.values()) {
			if (tracked.paradevId === itemId) return tracked.subagentIds;
		}
		return undefined;
	}

	/** The emitted subagent item id that owns a child session, if seen. */
	itemIdForChildSession(childSessionId: string): string | undefined {
		return this.paradevOf(this.byChildSession.get(childSessionId));
	}

	map(
		method: string,
		params: Record<string, unknown>,
		turnId: string,
	): AdapterEvent[] {
		switch (method) {
			case "item/started":
			case "item/updated":
			case "item/completed":
				return this.mapItem(method, params, turnId);
			case "item/delta":
				return this.mapDelta(params);
			default:
				return [];
		}
	}

	private now(): number {
		return this.options.now?.() ?? Date.now();
	}

	private paradevId(wireItemId: string): string {
		return `${this.options.idPrefix ?? ""}${wireItemId}`;
	}

	private nextStartMs(candidate?: number): number {
		const startedAtMs = Math.max(candidate ?? this.now(), this.lastStartMs + 1);
		this.lastStartMs = startedAtMs;
		return startedAtMs;
	}

	private track(wireItemId: string, candidateStart?: number): Tracked {
		const existing = this.items.get(wireItemId);
		if (existing) return existing;
		const tracked: Tracked = {
			revision: 0,
			paradevId: this.paradevId(wireItemId),
			wireKind: "",
			startedAtMs: this.nextStartMs(candidateStart),
			text: "",
			summary: [],
			summaryPart: 0,
			output: "",
			terminal: false,
			dropped: false,
		};
		this.items.set(wireItemId, tracked);
		return tracked;
	}

	private displayPath(path: string): string {
		const cwd = this.options.cwd;
		if (!cwd || !isAbsolute(path)) return path;
		const inside = relative(cwd, path);
		return inside !== "" && !inside.startsWith("..") ? inside : path;
	}

	private mapDelta(params: Record<string, unknown>): AdapterEvent[] {
		const parsed = deltaParamsSchema.safeParse(params);
		if (!parsed.success || parsed.data.delta === "") return [];
		const { itemId, delta } = parsed.data;
		const tracked = this.track(itemId);
		if (tracked.terminal || tracked.dropped) return [];
		const field = parsed.data.field ?? "text";
		const parentItemId = tracked.parentItemId ?? this.options.parentItemId;

		if (field === "output" || field === "visibleOutput") {
			tracked.output += delta;
			return [
				{
					kind: "delta",
					delta: { type: "terminal", itemId: tracked.paradevId, append: delta },
				},
			];
		}

		const summary = /^summary(?:\.(\d+))?$/.exec(field);
		if (summary) {
			const index = Number(summary[1] ?? 0);
			const hadText = tracked.summary.some((part) => part !== "");
			tracked.summary[index] = (tracked.summary[index] ?? "") + delta;
			const append =
				index > tracked.summaryPart && hadText ? `\n\n${delta}` : delta;
			tracked.summaryPart = Math.max(tracked.summaryPart, index);
			return [
				{
					kind: "delta",
					delta: {
						type: "text",
						itemId: tracked.paradevId,
						append,
						...(parentItemId ? { parentItemId } : {}),
					},
				},
			];
		}

		if (field !== "text") return [];
		tracked.text += delta;
		return [
			{
				kind: "delta",
				delta: {
					type: "text",
					itemId: tracked.paradevId,
					append: delta,
					...(parentItemId ? { parentItemId } : {}),
				},
			},
		];
	}

	private mapItem(
		method: string,
		params: Record<string, unknown>,
		turnId: string,
	): AdapterEvent[] {
		const parsed = itemParamsSchema.safeParse(params);
		if (!parsed.success) return [];
		const item = parsed.data.item;
		const terminal =
			method === "item/completed" || item.status !== "inProgress";
		const tracked = this.track(item.itemId, recordedMs(item.recordedAt));
		if (item.revision <= tracked.revision) return [];
		tracked.revision = item.revision;
		tracked.wireKind = item.kind;
		tracked.terminal = terminal;
		tracked.dropped =
			item.kind === "reminderChild" ||
			item.kind === "sideChat" ||
			item.kind === "subagentResult" ||
			(item.kind === "userMessage" && !this.options.userMessages);

		this.recordIds(item, tracked);
		tracked.text = mergeText(item.text, tracked.text, terminal);
		tracked.output = mergeText(item.visibleOutput, tracked.output, terminal);
		for (const [index, part] of (item.summary ?? []).entries()) {
			tracked.summary[index] = mergeText(
				part,
				tracked.summary[index] ?? "",
				terminal,
			);
		}

		tracked.turnId ??= turnId !== "" ? turnId : (item.turnId ?? undefined);
		this.resolveParent(item, tracked);
		if (tracked.dropped) return [];

		switch (item.kind) {
			case "backgroundTerminalCompletion":
				return this.backgroundDone(item, tracked);
			case "bodyCompletion":
				return this.bodyDone(item, tracked, terminal);
			case "earlierHistory":
				return this.earlierHistory(item, tracked);
			default:
				break;
		}

		const mapped = this.buildItem(item, tracked, terminal);
		if (!mapped || !tracked.turnId) return [];
		this.retain(tracked, mapped, item, terminal);
		return [{ kind: "item", item: mapped, turnId: tracked.turnId }];
	}

	private recordIds(item: MuseItem, tracked: Tracked): void {
		if (item.callId) this.byCallId.set(item.callId, item.itemId);
		if (item.kind === "subagent") {
			if (item.subagentId) {
				this.bySubagentId.set(item.subagentId, item.itemId);
				tracked.subagentIds = {
					...tracked.subagentIds,
					subagentId: item.subagentId,
				};
			}
			if (item.childSessionId) {
				this.byChildSession.set(item.childSessionId, item.itemId);
				tracked.subagentIds = {
					...tracked.subagentIds,
					childSessionId: item.childSessionId,
				};
			}
		}
		if (item.kind === "workflow" && item.workflowRunId) {
			this.byWorkflowRun.set(item.workflowRunId, item.itemId);
		}
	}

	private paradevOf(wireItemId: string | undefined): string | undefined {
		return wireItemId ? this.items.get(wireItemId)?.paradevId : undefined;
	}

	private resolveParent(item: MuseItem, tracked: Tracked): void {
		if (tracked.parentItemId) return;
		const derived =
			this.paradevOf(
				item.parentSubagentId
					? this.bySubagentId.get(item.parentSubagentId)
					: undefined,
			) ??
			(item.kind === "subagent" && item.workflowRunId
				? this.paradevOf(this.byWorkflowRun.get(item.workflowRunId))
				: undefined) ??
			(item.kind === "subagentInput" && item.subagentId
				? this.paradevOf(this.bySubagentId.get(item.subagentId))
				: undefined);
		const parent = derived ?? this.options.parentItemId;
		if (parent && parent !== tracked.paradevId) {
			tracked.parentItemId = parent;
		}
	}

	private retain(
		tracked: Tracked,
		mapped: Item,
		item: MuseItem,
		terminal: boolean,
	): void {
		if (mapped.kind === "tool_call" && (!terminal || item.background)) {
			tracked.lastItem = mapped;
		} else {
			tracked.lastItem = undefined;
		}
	}

	private base(tracked: Tracked, item: MuseItem, terminal: boolean) {
		return {
			id: tracked.paradevId,
			startedAtMs: tracked.startedAtMs,
			...(tracked.parentItemId ? { parentItemId: tracked.parentItemId } : {}),
			...(terminal
				? {
						completedAtMs: Math.max(
							recordedMs(item.recordedAt) ?? this.now(),
							tracked.startedAtMs,
						),
					}
				: {}),
		};
	}

	private buildItem(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): Item | null {
		switch (item.kind) {
			case "userMessage":
				return this.userMessage(item, tracked, terminal);
			case "agentMessage": {
				const message: AgentMessage = {
					...this.base(tracked, item, terminal),
					kind: "agent_message",
					text: tracked.text,
					agentMessageId: item.itemId,
				};
				return message;
			}
			case "reasoning": {
				const summary = tracked.summary.filter((part) => part !== "");
				const joined = summary.join("\n\n");
				const reasoning: Reasoning = {
					...this.base(tracked, item, terminal),
					kind: "reasoning",
					text: tracked.text !== "" ? tracked.text : joined,
					...(joined !== "" ? { summary: joined } : {}),
				};
				return reasoning;
			}
			case "toolCall":
				return this.toolCall(item, tracked, terminal);
			case "userShell":
				return this.userShell(item, tracked, terminal);
			case "subagent":
				return this.subagent(item, tracked, terminal);
			case "workflow":
				return this.workflow(item, tracked, terminal);
			case "subagentInput":
				return this.subagentInput(item, tracked, terminal);
			case "compaction":
				return this.notice(
					item,
					tracked,
					terminal,
					"compaction",
					this.compactionText(item, terminal),
				);
			case "hookRun":
				return this.hookRun(item, tracked, terminal);
			case "webSearch":
				return this.webSearchItem(item, tracked, terminal);
			case "monitorFeed":
				return this.notice(
					item,
					tracked,
					terminal,
					"info",
					item.text || item.fallbackText || item.monitorDescription || "",
				);
			case "systemNotice":
				return this.notice(
					item,
					tracked,
					terminal,
					item.noticeSeverity === "error" ? "error" : "info",
					item.text ?? item.fallbackText ?? "",
				);
			case "damagedRange":
				return this.notice(
					item,
					tracked,
					terminal,
					"error",
					"Part of this session's history could not be read" +
						(item.damagedRange?.missingRecords !== undefined
							? ` (${item.damagedRange.missingRecords} records missing)`
							: ""),
				);
			case "peerMessage":
				return this.notice(
					item,
					tracked,
					terminal,
					"info",
					item.peerMessage
						? `${item.peerMessage.senderLabel}: ${item.peerMessage.body}`
						: (item.fallbackText ?? ""),
				);
			case "scheduledFire":
			case "overdueNotice":
				return this.notice(
					item,
					tracked,
					terminal,
					"info",
					item.fallbackText || item.text || item.kind,
				);
			default:
				return this.notice(
					item,
					tracked,
					terminal,
					"info",
					item.fallbackText || `${item.kind}: ${item.status}`,
				);
		}
	}

	private notice(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
		noticeKind: Notice["noticeKind"],
		text: string,
	): Notice {
		return {
			...this.base(tracked, item, terminal),
			kind: "notice",
			noticeKind,
			...(text !== "" ? { text } : {}),
		};
	}

	private compactionText(item: MuseItem, terminal: boolean): string {
		if (!terminal) return "Compacting conversation history";
		if (item.outcome === "failed" || item.status === "failed") {
			return (
				"Could not compact conversation history" +
				(item.reason ? `: ${item.reason}` : "")
			);
		}
		if (item.outcome === "noop") return "Nothing to compact";
		if (item.status === "cancelled" || item.outcome === "cancelled") {
			return "Conversation history compaction was canceled";
		}
		return "Conversation history was compacted";
	}

	private hookRun(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): Item | null {
		if (!terminal) return null;
		if (item.status === "completed" && item.runStatus !== "blocked") {
			return null;
		}
		const name = item.label || item.event || item.hookKey || "Hook";
		const text = item.reason ? `${name}: ${item.reason}` : name;
		return this.notice(
			item,
			tracked,
			terminal,
			item.status === "completed" ? "info" : "error",
			text,
		);
	}

	private userMessage(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): UserMessage | null {
		const text = item.displayText ?? item.text ?? "";
		if (text !== "" && isHiddenText(text)) return null;
		const content: UserMessage["content"] = [];
		if (text !== "") content.push({ type: "text", text });
		for (const attachment of item.attachments ?? []) {
			if (!attachment.attachmentId) continue;
			content.push({
				type: "attachment",
				attachmentId: attachment.attachmentId,
				name: attachment.attachmentId,
				mimeType: attachment.mediaType,
			});
		}
		if (content.length === 0) return null;
		return {
			...this.base(tracked, item, terminal),
			kind: "user_message",
			content,
			...(item.commandId ? { clientId: item.commandId } : {}),
			...(item.retracted ? { discarded: true } : {}),
		};
	}

	private subagentInput(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): UserMessage | null {
		if (item.inputPhase === "queued") return null;
		if (!tracked.parentItemId) return null;
		const text = item.text ?? item.fallbackText ?? "";
		if (text === "") return null;
		const id = item.commandId
			? `${this.options.idPrefix ?? ""}subagent-input:${item.commandId}`
			: tracked.paradevId;
		return {
			...this.base(tracked, item, terminal),
			id,
			kind: "user_message",
			content: [{ type: "text", text }],
			...(item.commandId ? { clientId: item.commandId } : {}),
		};
	}

	private imageAttachments(item: MuseItem): ItemAttachment[] {
		return (item.modelVisibleContent ?? [])
			.filter((entry) => entry.type === "image")
			.map((entry) => ({
				type: "image" as const,
				path: this.displayPath(entry.path),
				mimeType: entry.mediaType,
				...(entry.width !== undefined ? { width: entry.width } : {}),
				...(entry.height !== undefined ? { height: entry.height } : {}),
			}));
	}

	private rawToolMeta(item: MuseItem): Record<string, unknown> {
		return defined({
			callId: item.callId,
			approvalId: item.approvalId,
			failureKind: item.failureKind,
			failureReason: item.failureReason,
			durationMs: item.durationMs,
			workId: item.workId,
			outputRef: item.outputRef,
			patchRef: item.patchRef,
			patchSummary: item.patchSummary,
			toolReceipt: item.toolReceipt,
			background: item.background,
			backgroundInitiator: item.backgroundInitiator,
			backgroundTarget: item.backgroundTarget,
			held: item.held,
			heldFor: item.heldFor,
			releaseCause: item.releaseCause,
			statusLine: item.statusLine,
			truncated: item.truncated,
			exitCode: item.exitCode,
			exitSignal: item.exitSignal,
		});
	}

	private labelFor(item: MuseItem, terminal: boolean): string | undefined {
		const label = item.displayLabel;
		if (!label) return item.bashTitle;
		if (!terminal) return label.active;
		return item.status === "completed" ? label.done : label.neutral;
	}

	private locationsFor(
		args: Record<string, unknown>,
		withLine: boolean,
	): { path: string; line?: number }[] {
		const paths: string[] = [];
		const single = fieldText(args, "path") || fieldText(args, "file_path");
		if (single !== "") paths.push(single);
		const many = args.paths;
		if (Array.isArray(many)) {
			for (const entry of many) {
				if (typeof entry === "string" && entry !== "") paths.push(entry);
			}
		}
		const offset = args.offset;
		return paths.map((path, index) => ({
			path: this.displayPath(path),
			...(withLine &&
			index === 0 &&
			typeof offset === "number" &&
			Number.isInteger(offset) &&
			offset > 0
				? { line: offset }
				: {}),
		}));
	}

	private toolCall(item: MuseItem, tracked: Tracked, terminal: boolean): Item {
		const toolName = item.tool ?? "";
		const baseName = baseToolName(toolName);
		const rawInput = parseArgs(item.args);
		const args = asRecord(rawInput);
		if (baseName === "write_todos") {
			const plan = this.plan(item, tracked, terminal, args);
			if (plan) return plan;
		}

		const mcp = mcpNameOf(toolName);
		const status = toolStatus(item, terminal);
		const label = this.labelFor(item, terminal);
		const output = tracked.output;
		const path = fieldText(args, "path") || fieldText(args, "file_path");
		const command = fieldText(args, "command") || fieldText(args, "cmd");
		const attachments = this.imageAttachments(item);
		const meta = this.rawToolMeta(item);

		let title = label ?? "";
		let toolKind: ToolKind = "other";
		let content: ToolContent[] =
			output !== "" ? [{ type: "text", text: output }] : [];
		let locations: { path: string; line?: number }[] = [];

		if (SHELL_TOOLS.has(baseName)) {
			toolKind = "execute";
			title ||=
				fieldText(args, "description") ||
				(command !== "" ? firstLine(command) : "Run command");
			content = [
				{
					type: "terminal",
					command: command || (item.commandText ?? ""),
					output,
					...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
					...(item.truncated ? { truncated: true } : {}),
				},
			];
		} else if (READ_TOOLS.has(baseName)) {
			toolKind = "read";
			title ||= path !== "" ? `Read ${this.displayPath(path)}` : "Read file";
			locations = this.locationsFor(args, true);
		} else if (WRITE_TOOLS.has(baseName)) {
			toolKind = "edit";
			title ||= path !== "" ? `Write ${this.displayPath(path)}` : "Write file";
			locations = this.locationsFor(args, false);
			if (path !== "" && typeof args.content === "string") {
				content = [
					{
						type: "diff",
						path: this.displayPath(path),
						oldText: null,
						newText: args.content,
					},
				];
			}
		} else if (
			EDIT_TOOLS.has(baseName) ||
			item.patchRef !== undefined ||
			item.patchSummary !== undefined
		) {
			toolKind = "edit";
			title ||= path !== "" ? `Edit ${this.displayPath(path)}` : "Edit file";
			locations = this.locationsFor(args, false);
		} else if (SEARCH_TOOLS.has(baseName)) {
			toolKind = baseName === "web_search" ? "fetch" : "search";
			const query = fieldText(args, "query") || fieldText(args, "pattern");
			title ||=
				baseName === "web_search"
					? query !== ""
						? `Web search: ${query}`
						: "Web search"
					: query !== ""
						? `Search ${query}`
						: "Search";
			locations = this.locationsFor(args, false);
		} else if (FETCH_TOOLS.has(baseName)) {
			toolKind = "fetch";
			const url = fieldText(args, "url");
			title ||= url !== "" ? `Fetch ${url}` : "Fetch";
		} else if (baseName.startsWith("subagent_") || baseName === "workflow") {
			toolKind = "think";
			const objective = fieldText(args, "objective");
			title ||=
				(objective !== "" ? firstLine(objective) : "") ||
				fieldText(args, "role") ||
				(baseName === "workflow" ? "Workflow" : "Subagent");
		} else if (mcp) {
			title ||= `${mcp.tool} (${mcp.server})`;
		}
		title ||= toolName !== "" ? toolName : "Tool call";

		const call: ToolCall = {
			...this.base(tracked, item, terminal),
			kind: "tool_call",
			title,
			toolKind,
			toolName: toolName !== "" ? toolName : "unknown",
			status,
			content,
			...(locations.length > 0 ? { locations } : {}),
			...(rawInput !== undefined ? { rawInput } : {}),
			...(Object.keys(meta).length > 0 ? { rawOutput: meta } : {}),
			...(attachments.length > 0 ? { attachments } : {}),
			...(mcp ? { mcpServer: { name: mcp.server, tool: mcp.tool } } : {}),
		};
		return call;
	}

	private plan(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
		args: Record<string, unknown>,
	): Plan | null {
		const todos = args.todos;
		if (!Array.isArray(todos)) return null;
		const entries: Plan["entries"] = [];
		for (const entry of todos) {
			const todo = asRecord(entry);
			const text = fieldText(todo, "text") || fieldText(todo, "content");
			if (text === "") continue;
			const status = fieldText(todo, "status");
			if (status === "cancelled" || status === "canceled") continue;
			entries.push({
				text,
				status:
					status === "in_progress" || status === "inProgress"
						? "in_progress"
						: status === "completed"
							? "completed"
							: "pending",
			});
		}
		if (entries.length === 0) return null;
		return {
			...this.base(tracked, item, terminal),
			id: `${this.options.idPrefix ?? ""}plan:${tracked.turnId ?? item.turnId ?? tracked.paradevId}`,
			kind: "plan",
			entries,
		};
	}

	private webSearchItem(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): ToolCall {
		const text = tracked.output || item.text || item.fallbackText || "";
		return {
			...this.base(tracked, item, terminal),
			kind: "tool_call",
			title: this.labelFor(item, terminal) ?? "Web search",
			toolKind: "fetch",
			toolName: "webSearch",
			status: toolStatus(item, terminal),
			content: text !== "" ? [{ type: "text", text }] : [],
		};
	}

	private userShell(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): ToolCall {
		const command = item.commandText ?? "";
		const meta = this.rawToolMeta(item);
		return {
			...this.base(tracked, item, terminal),
			kind: "tool_call",
			title: command !== "" ? firstLine(command) : "Run command",
			toolKind: "execute",
			toolName: "userShell",
			status: toolStatus(item, terminal),
			content: [
				{
					type: "terminal",
					command,
					output: tracked.output,
					...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
					...(item.truncated ? { truncated: true } : {}),
				},
			],
			rawInput: defined({ command, commandId: item.commandId }),
			...(Object.keys(meta).length > 0 ? { rawOutput: meta } : {}),
		};
	}

	private subagent(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): ToolCall {
		const status = subagentStatus(item, terminal);
		const agentName = item.agentPath
			? (item.agentPath.split("/").filter(Boolean).at(-1) ?? "")
			: "";
		const title =
			(item.role ?? "") ||
			agentName ||
			(item.objective ? firstLine(item.objective) : "") ||
			"Subagent";
		const content: ToolContent[] = [];
		if (item.objective) content.push({ type: "text", text: item.objective });
		const resultText = item.result?.text || item.result?.summary || "";
		if (resultText !== "" && resultText !== item.objective) {
			content.push({ type: "text", text: resultText });
		}
		if (item.failureReason) {
			content.push({ type: "text", text: item.failureReason });
		}
		const running = !terminal;
		const rawOutput = defined({
			result: item.result,
			usage: item.usage,
			durationMs: item.durationMs,
			failureKind: item.failureKind,
			failureReason: item.failureReason,
			truncated: item.truncated,
		});
		return {
			...this.base(tracked, item, terminal),
			kind: "tool_call",
			title,
			toolKind: "think",
			toolName: "subagent",
			status: toolStatus(item, terminal),
			content,
			rawInput: defined({
				subagentId: item.subagentId,
				childSessionId: item.childSessionId,
				agentPath: item.agentPath,
				role: item.role,
				objective: item.objective,
				parentSubagentId: item.parentSubagentId,
				workflowRunId: item.workflowRunId,
				depth: item.depth,
				controlStatus: item.controlStatus,
			}),
			...(Object.keys(rawOutput).length > 0 ? { rawOutput } : {}),
			subagent: true,
			subagentStatus: status,
			canSteer: running && item.subagentId !== undefined,
			canStop: running && item.subagentId !== undefined,
		};
	}

	private workflow(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): ToolCall {
		const title =
			item.entryId ||
			item.scriptId ||
			this.labelFor(item, terminal) ||
			"Workflow";
		const content: ToolContent[] = [];
		const summary =
			item.finalSummary || item.message || item.fallbackText || "";
		if (summary !== "") content.push({ type: "text", text: summary });
		const children = item.children ?? [];
		if (children.length > 0) {
			const lines = children.map((child) => {
				const name = child.label || child.childId;
				const state = child.terminal ?? child.status;
				const extra = child.failureReason ? `: ${child.failureReason}` : "";
				return `${name} (attempt ${child.attempt}) — ${state}${extra}`;
			});
			content.push({ type: "text", text: lines.join("\n") });
		}
		if (item.failureReason) {
			content.push({ type: "text", text: item.failureReason });
		}
		const rawOutput = defined({
			children: item.children,
			durationMs: item.durationMs,
			paused: item.paused,
			declaredPhase: item.declaredPhase,
			message: item.message,
			finalSummary: item.finalSummary,
			failureReason: item.failureReason,
			usage: item.usage,
		});
		return {
			...this.base(tracked, item, terminal),
			kind: "tool_call",
			title,
			toolKind: "think",
			toolName: "workflow",
			status: toolStatus(item, terminal),
			content,
			rawInput: defined({
				workflowRunId: item.workflowRunId,
				entryId: item.entryId,
				scriptId: item.scriptId,
				resumeFromRunId: item.resumeFromRunId,
				childPromptRefs: item.childPromptRefs,
				tokenBudget: item.tokenBudget,
			}),
			...(Object.keys(rawOutput).length > 0 ? { rawOutput } : {}),
			subagent: true,
			subagentStatus: subagentStatus(item, terminal),
			canStop: !terminal && item.stopAvailable !== false,
		};
	}

	private earlierHistory(item: MuseItem, tracked: Tracked): AdapterEvent[] {
		if (!tracked.turnId) return [];
		const events: AdapterEvent[] = [];
		const messages = item.earlierHistory?.messages ?? [];
		for (const [index, message] of messages.entries()) {
			const id = `${tracked.paradevId}:${index}`;
			const startedAtMs =
				index === 0
					? tracked.startedAtMs
					: this.nextStartMs(tracked.startedAtMs);
			if (message.role === "user") {
				events.push({
					kind: "item",
					turnId: tracked.turnId,
					item: {
						id,
						kind: "user_message",
						startedAtMs,
						completedAtMs: startedAtMs,
						content: [{ type: "text", text: message.text }],
						...(tracked.parentItemId
							? { parentItemId: tracked.parentItemId }
							: {}),
					},
				});
			} else if (message.role === "assistant") {
				events.push({
					kind: "item",
					turnId: tracked.turnId,
					item: {
						id,
						kind: "agent_message",
						startedAtMs,
						completedAtMs: startedAtMs,
						text: message.text,
						...(tracked.parentItemId
							? { parentItemId: tracked.parentItemId }
							: {}),
					},
				});
			}
		}
		return events;
	}

	private restateTool(
		origin: Tracked,
		patch: Partial<ToolCall>,
		completedAtMs: number,
	): AdapterEvent[] {
		const last = origin.lastItem;
		if (!last || last.kind !== "tool_call" || !origin.turnId) return [];
		const updated: ToolCall = {
			...(last as ToolCall),
			...patch,
			completedAtMs: Math.max(completedAtMs, origin.startedAtMs),
		};
		origin.lastItem = updated;
		origin.terminal = true;
		return [{ kind: "item", item: updated, turnId: origin.turnId }];
	}

	private backgroundDone(item: MuseItem, tracked: Tracked): AdapterEvent[] {
		const done = item.backgroundTerminalCompletion;
		if (!done) return [];
		const completedAtMs = recordedMs(item.recordedAt) ?? this.now();
		const originWire = this.byCallId.get(done.toolCallId);
		const origin = originWire ? this.items.get(originWire) : undefined;
		const status = statusWordToTool(
			done.terminalStatus,
			done.reason !== undefined,
		);
		if (origin?.lastItem && origin.lastItem.kind === "tool_call") {
			const previous = origin.lastItem as ToolCall;
			const kept = previous.content.filter(
				(entry) => entry.type !== "terminal",
			);
			const oldTerminal = previous.content.find(
				(entry): entry is Extract<ToolContent, { type: "terminal" }> =>
					entry.type === "terminal",
			);
			const output =
				done.output !== "" ? done.output : (oldTerminal?.output ?? "");
			return this.restateTool(
				origin,
				{
					status,
					content: [
						...kept,
						{
							type: "terminal",
							command: done.command,
							output,
							...(done.exitCode !== undefined
								? { exitCode: done.exitCode }
								: {}),
							...(done.outputTruncated ? { truncated: true } : {}),
						},
					],
					rawOutput: defined({
						...asRecord(previous.rawOutput),
						exitCode: done.exitCode,
						reason: done.reason,
						terminalStatus: done.terminalStatus,
					}),
				},
				completedAtMs,
			);
		}
		if (!tracked.turnId) return [];
		const call: ToolCall = {
			...this.base(tracked, item, true),
			kind: "tool_call",
			title: firstLine(done.command) || "Background command",
			toolKind: "execute",
			toolName: "backgroundCommand",
			status,
			content: [
				{
					type: "terminal",
					command: done.command,
					output: done.output,
					...(done.exitCode !== undefined ? { exitCode: done.exitCode } : {}),
					...(done.outputTruncated ? { truncated: true } : {}),
				},
			],
			rawOutput: defined({
				callId: done.toolCallId,
				reason: done.reason,
				terminalStatus: done.terminalStatus,
			}),
		};
		return [{ kind: "item", item: call, turnId: tracked.turnId }];
	}

	private bodyDone(
		item: MuseItem,
		tracked: Tracked,
		terminal: boolean,
	): AdapterEvent[] {
		const body = item.bodyCompletion;
		if (!body) return [];
		const completedAtMs = recordedMs(item.recordedAt) ?? this.now();
		const status = statusWordToTool(body.status, false);
		const originWire = body.originCallId
			? this.byCallId.get(body.originCallId)
			: undefined;
		const origin = originWire ? this.items.get(originWire) : undefined;
		if (origin?.lastItem && origin.lastItem.kind === "tool_call") {
			const previous = origin.lastItem as ToolCall;
			const baseContent =
				body.resultSummary !== ""
					? [
							...previous.content.filter((entry) => entry.type !== "terminal"),
							{ type: "text" as const, text: body.resultSummary },
						]
					: previous.content;
			return this.restateTool(
				origin,
				{
					status,
					content: baseContent,
					rawOutput: defined({
						...asRecord(previous.rawOutput),
						bodyStatus: body.status,
						receipt: body.receipt,
						correlation: body.correlation,
					}),
				},
				completedAtMs,
			);
		}
		if (!tracked.turnId) return [];
		const text = body.resultSummary || item.fallbackText || "";
		if (text === "") return [];
		const notice: Notice = {
			...this.base(tracked, item, terminal),
			kind: "notice",
			noticeKind: status === "failed" ? "error" : "info",
			text,
		};
		return [{ kind: "item", item: notice, turnId: tracked.turnId }];
	}
}
