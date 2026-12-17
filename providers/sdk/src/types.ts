export type TextContent = {
	type: "text";
	text: string;
	elements?: {
		byteRange: { start: number; end: number };
		elementKind: "file_mention" | "slash_command" | "other";
		label?: string;
		data?: unknown;
	}[];
	hidden?: boolean;
};

export type AttachmentPart = {
	type: "attachment";
	attachmentId?: string;
	fileId?: string;
	name: string;
	mimeType: string;
	sizeBytes?: number;
};

export type UserContent = TextContent | AttachmentPart;

export type ResolvedAttachment = {
	path: string;
	mimeType: string;
	data: string;
};

export type ResolveAttachment = (
	part: AttachmentPart,
) => Promise<ResolvedAttachment | null>;

export type ChatMcpServer =
	| {
			name: string;
			command: string;
			args: string[];
			env: Record<string, string>;
	  }
	| {
			name: string;
			type: "http" | "sse";
			url: string;
			headers: Record<string, string>;
	  };

export type Decision =
	| { type: "accept" }
	| { type: "accept_for_session" }
	| { type: "decline" }
	| { type: "cancel" }
	| { type: "option"; optionId: string }
	| { type: "form"; values: Record<string, string | string[]> };

export type SessionConfigOption = {
	id: string;
	label: string;
	category?: string;
	currentValue?: string;
	options: { id: string; label: string; description?: string }[];
};

export type AvailableCommand = {
	name: string;
	description?: string;
	hint?: string;
	category?: "native" | "mcp";
};

export type BackgroundTask = {
	id: string;
	kind: "process" | "subagent";
	name: string;
	detail?: string;
	parentId?: string;
	canStop: boolean;
	canSteer?: boolean;
	canBackground?: boolean;
	subagentStatus?: "running" | "idle" | "stopped" | "failed";
	startedAtMs: number;
};

export type SessionStatus =
	| "starting"
	| "running"
	| "awaiting_input"
	| "idle"
	| "not_loaded"
	| "offline"
	| "dead";

export type SessionState = {
	status: SessionStatus;
	harness: string;
	title?: string;
	modeId?: string;
	modelId?: string;
	availableModes?: { id: string; label: string }[];
	availableModels?: { id: string; label: string }[];
	availableCommands?: AvailableCommand[];
	configOptions?: SessionConfigOption[];
	harnessSessionId?: string;
	queuePaused?: boolean;
	queueControls?: boolean;
	usageLimit?: {
		hitAtMs: number;
		resetsAtMs?: number;
		resumeAtReset?: boolean;
		resumesAtMs?: number;
		window?: string;
		model?: string;
	};
	queuePausedByLimit?: boolean;
	queuePausedByShutdown?: boolean;
	backgroundTasks?: BackgroundTask[];
	awaitingBackground?: boolean;
};

export type SessionPatch = Partial<SessionState>;

export type Turn = {
	id: string;
	status: "running" | "completed" | "failed" | "interrupted";
	error?: {
		message: string;
		kind?: string;
		detail?: string;
		loginCommand?: string;
	};
	usage?: {
		inputTokens: number;
		cachedInputTokens: number;
		outputTokens: number;
		contextUsed?: number;
		contextSize?: number;
		costUsd?: number;
	};
	sessionUsage?: { contextUsed: number; contextSize: number; costUsd?: number };
	startedAtMs: number;
	completedAtMs?: number;
};

export type Delta =
	| { type: "text"; itemId: string; append: string; parentItemId?: string }
	| { type: "tool_input"; itemId: string; append: string }
	| { type: "terminal"; itemId: string; append: string }
	| { type: "background"; itemId: string; append: string };

export type ToolContent =
	| { type: "text"; text: string }
	| {
			type: "diff";
			path: string;
			oldText: string | null;
			newText: string;
			deleted?: boolean;
	  }
	| {
			type: "terminal";
			command: string;
			output: string;
			exitCode?: number;
			truncated?: boolean;
	  };

export type ItemAttachment =
	| {
			type: "image";
			path: string;
			mimeType: string;
			alt?: string;
			width?: number;
			height?: number;
	  }
	| { type: string; [key: string]: unknown };

type ItemBase = {
	id: string;
	parentItemId?: string;
	startedAtMs: number;
	completedAtMs?: number;
};

export type UserMessageItem = ItemBase & {
	kind: "user_message";
	from?: "parent";
	clientId?: string;
	queued?: boolean;
	discarded?: boolean;
	content: UserContent[];
};

export type AgentMessageItem = ItemBase & {
	kind: "agent_message";
	text: string;
	agentMessageId?: string;
	attachments?: ItemAttachment[];
	model?: string;
};

export type ReasoningItem = ItemBase & {
	kind: "reasoning";
	text: string;
	summary?: string;
};

export type ToolCallItem = ItemBase & {
	kind: "tool_call";
	title: string;
	toolKind:
		| "read"
		| "edit"
		| "delete"
		| "move"
		| "search"
		| "execute"
		| "think"
		| "fetch"
		| "other";
	toolName: string;
	status: "running" | "completed" | "failed" | "declined" | "canceled";
	content: ToolContent[];
	locations?: { path: string; line?: number }[];
	rawInput?: unknown;
	rawOutput?: unknown;
	subagent?: boolean;
	subagentStatus?: "running" | "idle" | "stopped" | "failed";
	canSteer?: boolean;
	canStop?: boolean;
	canBackground?: boolean;
	attachments?: ItemAttachment[];
	bodyOmitted?: boolean;
	mcpServer?: { name: string; tool: string; source?: string };
};

export type PlanItem = ItemBase & {
	kind: "plan";
	entries: { text: string; status: "pending" | "in_progress" | "completed" }[];
};

export type ApprovalRequestItem = ItemBase & {
	kind: "approval_request";
	targetItemId: string | null;
	title: string;
	detail?: ToolContent[];
	reason?: string;
	options?: {
		optionId: string;
		label: string;
		kind?: "allow_once" | "allow_always" | "reject_once" | "reject_always";
	}[];
	form?: {
		message: string;
		fields: {
			id: string;
			title?: string;
			description?: string;
			input: "single" | "multi" | "text" | "number" | "integer" | "boolean";
			required?: boolean;
			options?: { value: string; label: string; description?: string }[];
		}[];
	};
	link?: { url: string };
	status: "pending" | "answered" | "stale";
	decision?: Decision;
};

export type NoticeItem = ItemBase & {
	kind: "notice";
	noticeKind: "compaction" | "config_change" | "error" | "info";
	text?: string;
};

export type KnownItem =
	| UserMessageItem
	| AgentMessageItem
	| ReasoningItem
	| ToolCallItem
	| PlanItem
	| ApprovalRequestItem
	| NoticeItem;

export type UnknownItem = ItemBase & { kind: string; [key: string]: unknown };

export type Item = KnownItem | UnknownItem;

export type AdapterEvent =
	| { kind: "item"; item: Item; turnId: string }
	| { kind: "delta"; delta: Delta }
	| { kind: "turn"; turn: Turn }
	| { kind: "session"; session: SessionPatch };

export type ChatSelections = {
	modelId?: string;
	effortId?: string;
	modeId?: string;
	fast?: string;
};

export type HarnessStartOptions = ChatSelections & {
	cwd: string;
	resume?: { harnessSessionId: string; quiet?: boolean };
};

export type DiscoverNativeSessionsInput = { cwd: string; cursor?: string };

export type DiscoveredSession = {
	sessionId: string;
	cwd: string;
	title?: string;
	updatedAt?: string;
};

export type DiscoverSessionsResult = {
	supported: boolean;
	sessions: DiscoveredSession[];
	nextCursor?: string;
};

export interface HarnessAdapter {
	discoverModels?(cwd: string): Promise<SessionConfigOption[]>;
	start(options: HarnessStartOptions): AsyncIterable<AdapterEvent>;
	prompt(content: UserContent[]): void;
	cancelTurn(): void;
	canSteer?(): boolean;
	steer?(content: UserContent[]): Promise<boolean>;
	respondToApproval(approvalId: string, decision: Decision): void;
	setMode(modeId: string): Promise<boolean>;
	startSelections?(): Promise<ChatSelections>;
	setConfigOption?(configId: string, value: string): Promise<boolean>;
	fork?(cut?: { upToMessageId: string }): Promise<string | null>;
	stopBackgroundTask?(taskId: string): Promise<boolean>;
	steerSubagent?(taskId: string, content: UserContent[]): Promise<boolean>;
	backgroundSubagent?(taskId: string): Promise<boolean>;
	discoverSessions?(
		input: DiscoverNativeSessionsInput,
	): Promise<DiscoverSessionsResult>;
	dispose(): Promise<void>;
}

export type ProviderModel = {
	id: string;
	label: string;
	description?: string;
	efforts?: { id: string; label: string; model?: string }[];
	facets?: { role: string; value: string }[];
	supportsImages?: boolean;
};

export type ProviderCatalog = {
	models: ProviderModel[];
	defaultModel?: string;
	defaultEffort?: string;
	availability: "reported" | "unknown";
};

export type ProviderQuotaWindow = {
	id: string;
	label: string;
	usedPercent: number;
	resetsAt: string | null;
};

export type ProviderQuotaStatus =
	| "ok"
	| "token_expired"
	| "token_stale"
	| "unavailable"
	| "signed_out";

export type ProviderQuotaAccount = {
	credentialKind: "subscription" | "api_key";
	accountKey: string;
	quotaIdentity?: string | null;
	sourceLabel: string;
	label?: string | null;
	email: string | null;
	plan: string | null;
	status: ProviderQuotaStatus;
	statusDetail: string | null;
	windows: ProviderQuotaWindow[];
	isDefault: boolean;
	fetchedAt: string;
};

export type ProviderUsageLogEntry = {
	model: string;
	timestampMs: number;
	cwd: string | null;
	sessionId: string;
	uncachedInput: number;
	cachedInput: number;
	cacheWrite5m: number;
	cacheWrite1h: number;
	output: number;
	reasoningOutput: number;
	costUsd?: number;
	sessionLabel?: string;
};
