import type {
	Decision,
	DiscoverSessionsResult,
	SessionConfigOption,
	UserContent,
} from "@superset/chat/protocol";
import type {
	AdapterEvent,
	AttachmentPart,
	ChatMcpServer,
	HarnessStartOptions,
	ResolvedAttachment,
} from "../harness/types";

export const PROVIDER_WORKER_API = 1;
export const PROVIDER_WORKER_API_MIN = 1;
export const PROVIDER_WORKER_API_MAX = 1;

export type ProviderWorkerLimits = {
	maxFrameBytes: number;
	maxQueuedEvents: number;
	maxPendingRequests: number;
	maxPendingPrompts: number;
	maxAttachmentDataChars: number;
	maxStderrTailChars: number;
	maxHistoryRows?: number;
	maxHistoryNodes?: number;
	maxHistoryNodesPerRow?: number;
};

export const DEFAULT_MAX_HISTORY_ROWS = 200_000;
export const DEFAULT_MAX_HISTORY_NODES = 2_600_000;
export const DEFAULT_MAX_HISTORY_NODES_PER_ROW = 64;

export const DEFAULT_PROVIDER_WORKER_LIMITS: ProviderWorkerLimits = {
	maxFrameBytes: 16 * 1024 * 1024,
	maxQueuedEvents: 1024,
	maxPendingRequests: 256,
	maxPendingPrompts: 64,
	maxAttachmentDataChars: 12 * 1024 * 1024,
	maxStderrTailChars: 8192,
	maxHistoryRows: DEFAULT_MAX_HISTORY_ROWS,
	maxHistoryNodes: DEFAULT_MAX_HISTORY_NODES,
	maxHistoryNodesPerRow: DEFAULT_MAX_HISTORY_NODES_PER_ROW,
};

const MAX_DEPTH = 48;
const MAX_OBJECT_KEYS = 512;
const MAX_ARRAY_LENGTH = 4096;
const MAX_NODES = 20_000;
const MAX_STRING_CHARS = 8 * 1024 * 1024;
const MAX_ID_CHARS = 512;
const MAX_METHOD_CHARS = 128;
const MAX_CONTENT_PARTS = 64;
const MAX_PATH_CHARS = 4096;

export const RPC_PARSE_ERROR = -32700;
export const RPC_INVALID_REQUEST = -32600;
export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INVALID_PARAMS = -32602;
export const RPC_INTERNAL_ERROR = -32603;
export const RPC_INCOMPATIBLE_API = -32001;
export const RPC_NOT_STARTED = -32002;
export const RPC_FRAME_TOO_LARGE = -32003;
export const RPC_TIMEOUT = -32004;
export const RPC_OVERLOADED = -32005;

export class ProviderWorkerError extends Error {
	constructor(
		readonly rpcCode: number,
		message: string,
	) {
		super(message);
		this.name = "ProviderWorkerError";
	}
}

export type RpcId = string | number;

export type WorkerFrame = {
	jsonrpc: "2.0";
	id?: RpcId;
	method?: string;
	params?: unknown;
	result?: unknown;
	error?: { code: number; message: string };
};

export const WorkerMethod = {
	hello: "hello",
	start: "start",
	prompt: "prompt",
	cancelTurn: "cancelTurn",
	steer: "steer",
	respondToApproval: "respondToApproval",
	setMode: "setMode",
	startSelections: "startSelections",
	setConfigOption: "setConfigOption",
	fork: "fork",
	stopBackgroundTask: "stopBackgroundTask",
	steerSubagent: "steerSubagent",
	backgroundSubagent: "backgroundSubagent",
	discoverModels: "discoverModels",
	discoverSessions: "discoverSessions",
	models: "models",
	quota: "quota",
	history: "history",
	dispose: "dispose",
	event: "event",
	fatal: "fatal",
	ended: "ended",
	resolveAttachment: "resolveAttachment",
	pluginMcpServers: "pluginMcpServers",
} as const;

export type HelloParams = {
	apiMin: number;
	apiMax: number;
	nonce: string;
	command: string;
	cwd: string;
	mcpServers: ChatMcpServer[];
	features: string[];
};

export type HelloResult = {
	api: number;
	nonce: string;
	features: string[];
};

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(code: number, message: string): never {
	throw new ProviderWorkerError(code, message);
}

export type BoundedJsonOptions = {
	maxNodes?: number;
	maxArrayLength?: number;
	maxDepth?: number;
	maxStringChars?: number;
	maxObjectKeys?: number;
};

export function validateBoundedJson(
	value: unknown,
	what = "value",
	options: BoundedJsonOptions = {},
): void {
	const maxNodes = options.maxNodes ?? MAX_NODES;
	const maxArrayLength = options.maxArrayLength ?? MAX_ARRAY_LENGTH;
	const maxDepth = options.maxDepth ?? MAX_DEPTH;
	const maxStringChars = options.maxStringChars ?? MAX_STRING_CHARS;
	const maxObjectKeys = options.maxObjectKeys ?? MAX_OBJECT_KEYS;
	let nodes = 0;
	const walk = (current: unknown, depth: number): void => {
		nodes += 1;
		if (nodes > maxNodes) fail(RPC_INVALID_PARAMS, `${what} is too large`);
		if (depth > maxDepth) fail(RPC_INVALID_PARAMS, `${what} is too deep`);
		if (typeof current === "string") {
			if (current.length > maxStringChars) {
				fail(RPC_INVALID_PARAMS, `${what} has an oversized string`);
			}
			return;
		}
		if (typeof current === "number") {
			if (!Number.isFinite(current)) {
				fail(RPC_INVALID_PARAMS, `${what} has a non-finite number`);
			}
			return;
		}
		if (
			current === null ||
			typeof current === "boolean" ||
			current === undefined
		) {
			return;
		}
		if (Array.isArray(current)) {
			if (current.length > maxArrayLength) {
				fail(RPC_INVALID_PARAMS, `${what} has an oversized array`);
			}
			for (const entry of current) walk(entry, depth + 1);
			return;
		}
		if (isRecord(current)) {
			const keys = Object.keys(current);
			if (keys.length > maxObjectKeys) {
				fail(RPC_INVALID_PARAMS, `${what} has an oversized object`);
			}
			for (const key of keys) walk(current[key], depth + 1);
			return;
		}
		fail(RPC_INVALID_PARAMS, `${what} is not JSON data`);
	};
	walk(value, 0);
}

function boundedLimit(
	value: number | undefined,
	fallback: number,
	hardMax: number,
): number {
	return value !== undefined && Number.isFinite(value) && value > 0
		? Math.min(Math.floor(value), hardMax)
		: fallback;
}

export function historyBounds(limits: ProviderWorkerLimits): {
	maxRows: number;
	maxNodes: number;
	maxNodesPerRow: number;
} {
	return {
		maxRows: boundedLimit(
			limits.maxHistoryRows,
			DEFAULT_MAX_HISTORY_ROWS,
			DEFAULT_MAX_HISTORY_ROWS,
		),
		maxNodes: boundedLimit(
			limits.maxHistoryNodes,
			DEFAULT_MAX_HISTORY_NODES,
			DEFAULT_MAX_HISTORY_NODES,
		),
		maxNodesPerRow: boundedLimit(
			limits.maxHistoryNodesPerRow,
			DEFAULT_MAX_HISTORY_NODES_PER_ROW,
			DEFAULT_MAX_HISTORY_NODES_PER_ROW,
		),
	};
}

export function historyFrameOptions(
	limits: ProviderWorkerLimits,
): BoundedJsonOptions {
	const bounds = historyBounds(limits);
	return {
		maxNodes: bounds.maxNodes + MAX_NODES,
		maxArrayLength: bounds.maxRows,
		maxDepth: 16,
		maxStringChars: 8192,
		maxObjectKeys: 64,
	};
}

export function validateHistoryResult(
	value: unknown,
	limits: ProviderWorkerLimits,
): unknown[] {
	const bounds = historyBounds(limits);
	if (!Array.isArray(value)) {
		fail(RPC_INVALID_PARAMS, "history result must be an array");
	}
	if (value.length > bounds.maxRows) {
		fail(RPC_INVALID_PARAMS, "history result has too many rows");
	}
	let totalNodes = 1;
	for (const row of value as unknown[]) {
		let rowNodes = 0;
		const walk = (current: unknown, depth: number): void => {
			rowNodes += 1;
			totalNodes += 1;
			if (rowNodes > bounds.maxNodesPerRow) {
				fail(RPC_INVALID_PARAMS, "history row exceeds its bounds");
			}
			if (totalNodes > bounds.maxNodes) {
				fail(RPC_INVALID_PARAMS, "history result is too large");
			}
			if (depth > 8) fail(RPC_INVALID_PARAMS, "history row is too deep");
			if (typeof current === "string") {
				if (current.length > 8192) {
					fail(RPC_INVALID_PARAMS, "history row has an oversized string");
				}
				return;
			}
			if (typeof current === "number") {
				if (!Number.isFinite(current)) {
					fail(RPC_INVALID_PARAMS, "history row has a non-finite number");
				}
				return;
			}
			if (
				current === null ||
				typeof current === "boolean" ||
				current === undefined
			) {
				return;
			}
			if (Array.isArray(current)) {
				if (current.length > 64) {
					fail(RPC_INVALID_PARAMS, "history row has an oversized array");
				}
				for (const entry of current) walk(entry, depth + 1);
				return;
			}
			if (isRecord(current)) {
				const keys = Object.keys(current);
				if (keys.length > 64) {
					fail(RPC_INVALID_PARAMS, "history row has an oversized object");
				}
				for (const key of keys) walk(current[key], depth + 1);
				return;
			}
			fail(RPC_INVALID_PARAMS, "history row is not JSON data");
		};
		walk(row, 0);
	}
	return value as unknown[];
}

function boundedString(
	value: unknown,
	what: string,
	max = MAX_ID_CHARS,
): string {
	if (typeof value !== "string" || value.length === 0 || value.length > max) {
		fail(RPC_INVALID_PARAMS, `${what} must be a bounded string`);
	}
	return value as string;
}

function optionalString(
	value: unknown,
	what: string,
	max = MAX_ID_CHARS,
): string | undefined {
	if (value === undefined) return undefined;
	return boundedString(value, what, max);
}

function finiteNumber(value: unknown, what: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		fail(RPC_INVALID_PARAMS, `${what} must be a finite number`);
	}
	return value as number;
}

const SESSION_STATUSES = new Set([
	"starting",
	"running",
	"awaiting_input",
	"idle",
	"not_loaded",
	"offline",
	"dead",
]);
const TURN_STATUSES = new Set([
	"running",
	"completed",
	"failed",
	"interrupted",
]);
const DELTA_TYPES = new Set(["text", "tool_input", "terminal", "background"]);

export function validateAdapterEvent(value: unknown): AdapterEvent {
	validateBoundedJson(value, "event");
	if (!isRecord(value)) fail(RPC_INVALID_PARAMS, "event must be an object");
	const kind = value.kind;
	if (kind === "item") {
		if (!isRecord(value.item)) {
			fail(RPC_INVALID_PARAMS, "event.item must be an object");
		}
		boundedString(value.item.id, "event.item.id");
		boundedString(value.item.kind, "event.item.kind");
		finiteNumber(value.item.startedAtMs, "event.item.startedAtMs");
		if (value.item.parentItemId !== undefined) {
			boundedString(value.item.parentItemId, "event.item.parentItemId");
		}
		boundedString(value.turnId, "event.turnId");
		return value as unknown as AdapterEvent;
	}
	if (kind === "delta") {
		if (!isRecord(value.delta)) {
			fail(RPC_INVALID_PARAMS, "event.delta must be an object");
		}
		if (
			typeof value.delta.type !== "string" ||
			!DELTA_TYPES.has(value.delta.type)
		) {
			fail(RPC_INVALID_PARAMS, "event.delta.type is not supported");
		}
		boundedString(value.delta.itemId, "event.delta.itemId");
		if (typeof value.delta.append !== "string") {
			fail(RPC_INVALID_PARAMS, "event.delta.append must be a string");
		}
		return value as unknown as AdapterEvent;
	}
	if (kind === "turn") {
		if (!isRecord(value.turn)) {
			fail(RPC_INVALID_PARAMS, "event.turn must be an object");
		}
		boundedString(value.turn.id, "event.turn.id");
		if (
			typeof value.turn.status !== "string" ||
			!TURN_STATUSES.has(value.turn.status)
		) {
			fail(RPC_INVALID_PARAMS, "event.turn.status is not supported");
		}
		finiteNumber(value.turn.startedAtMs, "event.turn.startedAtMs");
		return value as unknown as AdapterEvent;
	}
	if (kind === "session") {
		if (!isRecord(value.session)) {
			fail(RPC_INVALID_PARAMS, "event.session must be an object");
		}
		if (
			value.session.status !== undefined &&
			(typeof value.session.status !== "string" ||
				!SESSION_STATUSES.has(value.session.status))
		) {
			fail(RPC_INVALID_PARAMS, "event.session.status is not supported");
		}
		if (value.session.harnessSessionId !== undefined) {
			boundedString(
				value.session.harnessSessionId,
				"event.session.harnessSessionId",
				MAX_PATH_CHARS,
			);
		}
		return value as unknown as AdapterEvent;
	}
	fail(RPC_INVALID_PARAMS, "event.kind is not supported");
}

export function validateUserContent(value: unknown): UserContent[] {
	validateBoundedJson(value, "content");
	if (!Array.isArray(value) || value.length > MAX_CONTENT_PARTS) {
		fail(RPC_INVALID_PARAMS, "content must be a bounded array");
	}
	for (const part of value) {
		if (!isRecord(part))
			fail(RPC_INVALID_PARAMS, "content part must be an object");
		if (part.type === "text") {
			if (typeof part.text !== "string") {
				fail(RPC_INVALID_PARAMS, "text content needs text");
			}
		} else if (part.type === "attachment") {
			if (!part.attachmentId && !part.fileId) {
				fail(RPC_INVALID_PARAMS, "attachment needs an id");
			}
			boundedString(part.name, "attachment.name", MAX_PATH_CHARS);
			boundedString(part.mimeType, "attachment.mimeType", 256);
		} else {
			fail(RPC_INVALID_PARAMS, "content part type is not supported");
		}
	}
	return value as UserContent[];
}

export function validateDecision(value: unknown): Decision {
	validateBoundedJson(value, "decision");
	if (!isRecord(value) || typeof value.type !== "string") {
		fail(RPC_INVALID_PARAMS, "decision must be an object with a type");
	}
	return value as unknown as Decision;
}

export function validateStartOptions(value: unknown): HarnessStartOptions {
	validateBoundedJson(value, "start options");
	if (!isRecord(value))
		fail(RPC_INVALID_PARAMS, "start options must be an object");
	boundedString(value.cwd, "start.cwd", MAX_PATH_CHARS);
	if (
		value.workspaceTrusted !== undefined &&
		typeof value.workspaceTrusted !== "boolean"
	)
		fail(RPC_INVALID_PARAMS, "start.workspaceTrusted must be a boolean");
	optionalString(value.modelId, "start.modelId");
	optionalString(value.effortId, "start.effortId");
	optionalString(value.modeId, "start.modeId");
	optionalString(value.fast, "start.fast");
	if (value.resume !== undefined) {
		if (!isRecord(value.resume)) {
			fail(RPC_INVALID_PARAMS, "start.resume must be an object");
		}
		boundedString(
			value.resume.harnessSessionId,
			"start.resume.harnessSessionId",
			MAX_PATH_CHARS,
		);
	}
	return value as unknown as HarnessStartOptions;
}

export function validateAttachmentPart(value: unknown): AttachmentPart {
	validateBoundedJson(value, "attachment");
	if (!isRecord(value) || value.type !== "attachment") {
		fail(RPC_INVALID_PARAMS, "attachment part is invalid");
	}
	return value as unknown as AttachmentPart;
}

export function validateResolvedAttachment(
	value: unknown,
	limits: ProviderWorkerLimits,
): ResolvedAttachment | null {
	if (value === null) return null;
	validateBoundedJson(value, "resolved attachment");
	if (!isRecord(value)) {
		fail(RPC_INVALID_PARAMS, "resolved attachment must be an object or null");
	}
	boundedString(value.path, "resolved.path", MAX_PATH_CHARS);
	boundedString(value.mimeType, "resolved.mimeType", 256);
	if (
		typeof value.data !== "string" ||
		value.data.length > limits.maxAttachmentDataChars
	) {
		fail(RPC_INVALID_PARAMS, "resolved attachment data is oversized");
	}
	return value as unknown as ResolvedAttachment;
}

export function validateMcpServers(value: unknown): ChatMcpServer[] {
	validateBoundedJson(value, "mcp servers");
	if (!Array.isArray(value) || value.length > 128) {
		fail(RPC_INVALID_PARAMS, "mcp servers must be a bounded array");
	}
	for (const server of value) {
		if (!isRecord(server))
			fail(RPC_INVALID_PARAMS, "mcp server must be an object");
		boundedString(server.name, "mcp server name", 256);
	}
	return value as ChatMcpServer[];
}

export function validateConfigOptions(value: unknown): SessionConfigOption[] {
	validateBoundedJson(value, "config options");
	if (!Array.isArray(value) || value.length > 256) {
		fail(RPC_INVALID_PARAMS, "config options must be a bounded array");
	}
	for (const option of value) {
		if (!isRecord(option))
			fail(RPC_INVALID_PARAMS, "config option must be an object");
		boundedString(option.id, "config option id");
		if (!Array.isArray(option.options)) {
			fail(RPC_INVALID_PARAMS, "config option needs options");
		}
	}
	return value as SessionConfigOption[];
}

export function validateDiscoverSessions(
	value: unknown,
): DiscoverSessionsResult {
	validateBoundedJson(value, "discovered sessions");
	if (
		!isRecord(value) ||
		typeof value.supported !== "boolean" ||
		!Array.isArray(value.sessions)
	) {
		fail(RPC_INVALID_PARAMS, "discovered sessions result is invalid");
	}
	return value as unknown as DiscoverSessionsResult;
}

export function validateHelloParams(value: unknown): HelloParams {
	validateBoundedJson(value, "hello");
	if (!isRecord(value)) fail(RPC_INVALID_PARAMS, "hello must be an object");
	const apiMin = finiteNumber(value.apiMin, "hello.apiMin");
	const apiMax = finiteNumber(value.apiMax, "hello.apiMax");
	boundedString(value.nonce, "hello.nonce");
	boundedString(value.command, "hello.command", MAX_PATH_CHARS);
	boundedString(value.cwd, "hello.cwd", MAX_PATH_CHARS);
	return {
		apiMin,
		apiMax,
		nonce: value.nonce as string,
		command: value.command as string,
		cwd: value.cwd as string,
		mcpServers: validateMcpServers(value.mcpServers ?? []),
		features: Array.isArray(value.features)
			? value.features
					.filter((f): f is string => typeof f === "string")
					.slice(0, 64)
			: [],
	};
}

export function validateHelloResult(
	value: unknown,
	nonce: string,
): HelloResult {
	validateBoundedJson(value, "hello result");
	if (!isRecord(value))
		fail(RPC_INVALID_PARAMS, "hello result must be an object");
	const api = finiteNumber(value.api, "hello result api");
	if (value.nonce !== nonce) {
		fail(RPC_INVALID_PARAMS, "hello result nonce does not match");
	}
	if (api < PROVIDER_WORKER_API_MIN || api > PROVIDER_WORKER_API_MAX) {
		fail(
			RPC_INCOMPATIBLE_API,
			`provider worker api ${api} is not supported by this host`,
		);
	}
	return {
		api,
		nonce,
		features: Array.isArray(value.features)
			? value.features
					.filter((f): f is string => typeof f === "string")
					.slice(0, 64)
			: [],
	};
}

export function encodeFrame(
	frame: WorkerFrame,
	limits: ProviderWorkerLimits,
): string {
	const line = JSON.stringify(frame);
	if (Buffer.byteLength(line, "utf8") > limits.maxFrameBytes) {
		fail(RPC_FRAME_TOO_LARGE, "frame exceeds the size limit");
	}
	return line;
}

export function parseFrameLine(
	line: string,
	limits: ProviderWorkerLimits,
	bounds: BoundedJsonOptions = {},
): WorkerFrame {
	if (Buffer.byteLength(line, "utf8") > limits.maxFrameBytes) {
		fail(RPC_FRAME_TOO_LARGE, "frame exceeds the size limit");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		fail(RPC_PARSE_ERROR, "frame is not valid JSON");
	}
	validateBoundedJson(parsed, "frame", bounds);
	if (!isRecord(parsed)) fail(RPC_INVALID_REQUEST, "frame must be an object");
	if (parsed.jsonrpc !== "2.0") {
		fail(RPC_INVALID_REQUEST, "frame jsonrpc must be 2.0");
	}
	const frame = parsed as WorkerFrame;
	if (frame.id !== undefined) {
		const idOk =
			typeof frame.id === "number" ||
			(typeof frame.id === "string" && frame.id.length <= MAX_ID_CHARS);
		if (!idOk) fail(RPC_INVALID_REQUEST, "frame id is invalid");
	}
	if (frame.method !== undefined) {
		if (
			typeof frame.method !== "string" ||
			frame.method.length > MAX_METHOD_CHARS
		) {
			fail(RPC_INVALID_REQUEST, "frame method is invalid");
		}
	}
	if (frame.error !== undefined) {
		if (
			!isRecord(frame.error) ||
			typeof frame.error.code !== "number" ||
			typeof frame.error.message !== "string"
		) {
			fail(RPC_INVALID_REQUEST, "frame error is invalid");
		}
	}
	return frame;
}

export class LineSplitter {
	private buffered = "";

	constructor(private readonly limits: ProviderWorkerLimits) {}

	push(chunk: string): string[] {
		this.buffered += chunk;
		const lines: string[] = [];
		let newline = this.buffered.indexOf("\n");
		while (newline !== -1) {
			let line = this.buffered.slice(0, newline);
			this.buffered = this.buffered.slice(newline + 1);
			if (line.endsWith("\r")) line = line.slice(0, -1);
			if (line.length > 0) lines.push(line);
			newline = this.buffered.indexOf("\n");
		}
		if (Buffer.byteLength(this.buffered, "utf8") > this.limits.maxFrameBytes) {
			fail(RPC_FRAME_TOO_LARGE, "frame exceeds the size limit");
		}
		return lines;
	}

	get pendingBytes(): number {
		return Buffer.byteLength(this.buffered, "utf8");
	}
}

export function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	return String(error);
}

export function rpcCodeOf(error: unknown): number {
	if (error instanceof ProviderWorkerError) return error.rpcCode;
	return RPC_INTERNAL_ERROR;
}
