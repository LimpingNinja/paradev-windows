import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve, win32 } from "node:path";
import {
	type ChatSelections,
	CONTINUE_PROMPT,
	deriveQueuedPrompts,
	deriveTimeline,
	emptySnapshot,
	isContinuePrompt,
	isStartingMode,
	outlineSnapshot,
	reduceMany,
	SELECTION_CATEGORIES,
	type SelectionCategory,
	type SessionOutline,
	type SessionSnapshot,
	type StoredItem,
	selectionCategoryOf,
	selectionKey,
	sessionSelections,
	userStopOf,
	withoutWaitingContinues,
} from "@superset/chat/core";
import type {
	AgentMessage,
	ApprovalRequest,
	BackgroundSubagentInput,
	CancelTurnInput,
	CloseSessionInput,
	Cursor,
	DiscoverSessionsResult,
	DurableEvent,
	GetItemsInput,
	GetSessionInput,
	GetTurnChangesInput,
	PromptInput,
	QueuedPromptInput,
	RespondToApprovalInput,
	RespondToUsageLimitInput,
	ResumeQueueInput,
	SetConfigOptionInput,
	SetModeInput,
	SteerSubagentInput,
	StopBackgroundTaskInput,
	Turn,
	UserContent,
	UserMessage,
} from "@superset/chat/protocol";
import {
	AGENT_DEFAULT_MODE,
	backgroundSubagentInputSchema,
	cancelTurnInputSchema,
	closeSessionInputSchema,
	createSessionInputSchema,
	discoverSessionsInputSchema,
	forkSessionInputSchema,
	getItemBodiesInputSchema,
	getItemsInputSchema,
	getOutlineInputSchema,
	getSessionInputSchema,
	getTurnChangesInputSchema,
	listSessionsInputSchema,
	promptInputSchema,
	queuedPromptInputSchema,
	respondToApprovalInputSchema,
	respondToUsageLimitInputSchema,
	resumeQueueInputSchema,
	rewindSessionInputSchema,
	sessionNotRunningMessage,
	setConfigOptionInputSchema,
	setModeInputSchema,
	steerSubagentInputSchema,
	stopBackgroundTaskInputSchema,
	type UndoTurnFilesInput,
	type UpdateQueuedPromptInput,
	undoTurnFilesInputSchema,
	updateQueuedPromptInputSchema,
} from "@superset/chat/protocol";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import type {
	ChatCheckpoints,
	TurnAnchors,
	TurnChanges,
	TurnUndoResult,
} from "../../checkpoints";
import type { ChatDb, ChatOperationRow, ChatSessionRow } from "../../db";
import { chatSubagentLinks } from "../../db";
import type { ChatJournal } from "../../journal";
import type { ChatSessionStore } from "../../projection";
import type { TakeoverAttempt } from "../../recovery";
import {
	deterministicCommandId,
	OperationConflictError,
	OperationStore,
	payloadDigest,
	TakeoverStore,
	takeoverLeaseKey,
} from "../../recovery";
import type { ChatResetReason, PageResult } from "../../replay";
import { latestSeq, readPage, readSince } from "../../replay";
import type { SelectionMemory } from "../../selections";
import type {
	CarriedSession,
	LiveSessionRegistry,
	PromptResult,
	QueueState,
	UnfinishedSession,
} from "../../sessions";
import { replayKey } from "../../sessions";
import { SubagentItems } from "../../stream";

export const createSessionCommandSchema = createSessionInputSchema
	.omit({ workspaceId: true })
	.extend({
		scopeId: z.string().min(1),
		cwd: z.string().min(1),
		/** Opened by a person, who can answer an approval, so the remembered mode is safe to start in. */
		interactive: z.boolean().optional(),
		/** `null` launches on the default account and inherits no config from another chat. */
		agentConfigId: z.string().min(1).nullable().optional(),
		/** Taken when free; a taken id is never overwritten, the session gets a fresh one. */
		sessionId: z.string().uuid().optional(),
		resume: z
			.object({
				harnessSessionId: z.string().min(1),
				quiet: z.boolean().optional(),
				strict: z.boolean().optional(),
				replacesSessionId: z.string().min(1).optional(),
			})
			.optional(),
	});
export type CreateSessionCommandInput = z.input<
	typeof createSessionCommandSchema
>;

export const forkSessionCommandSchema = forkSessionInputSchema.extend({
	cwd: z.string().min(1),
});
export type ForkSessionCommandInput = z.input<typeof forkSessionCommandSchema>;

export const rewindSessionCommandSchema = rewindSessionInputSchema.extend({
	cwd: z.string().min(1),
});
export type RewindSessionCommandInput = z.input<
	typeof rewindSessionCommandSchema
>;

function lastAgentMessageId(events: DurableEvent[]): string | null {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i];
		if (
			event?.type !== "item" ||
			event.item.kind !== "agent_message" ||
			event.item.parentItemId
		)
			continue;
		const id = (event.item as AgentMessage).agentMessageId;
		if (id) return id;
	}
	return null;
}

/**
 * The finished turns and items shown before `itemId`, or null when it is not
 * there. `midTurn` is set when `itemId` was sent into a turn already running.
 */
function transcriptBefore(
	snapshot: SessionSnapshot,
	itemId: string,
	harness: string,
): { events: DurableEvent[]; midTurn: boolean } | null {
	const events: DurableEvent[] = [];
	for (const group of deriveTimeline(snapshot, { harness })) {
		const items = group.entries.flatMap((entry) =>
			entry.kind === "tool_run" ? entry.items : [entry.item],
		);
		const index = items.findIndex((item) => item.id === itemId);
		const kept = (index === -1 ? items : items.slice(0, index)).filter(
			(item) =>
				item.kind !== "approval_request" ||
				(item as ApprovalRequest).status !== "pending",
		);
		if (kept.length > 0) {
			if (group.turn) events.push({ type: "turn", turn: group.turn });
			for (const item of kept) {
				events.push({ type: "item", item, turnId: group.turnId });
			}
		}
		if (index !== -1) return { events, midTurn: index > 0 };
	}
	return null;
}

/** Rows whose title contains `query`, case-insensitively; all rows without one. */
export function sessionsTitled<Row extends { title: string | null }>(
	rows: readonly Row[],
	query: string | undefined,
): readonly Row[] {
	const needle = query?.trim().toLowerCase();
	return needle
		? rows.filter((row) => row.title?.toLowerCase().includes(needle))
		: rows;
}

function carriedFrom(
	snapshot: SessionSnapshot,
	harness: string,
): CarriedSession {
	const canceledToolIds = new Set<string>();
	const hiddenStopKeys = new Set<string>();
	for (const { item } of snapshot.items.values()) {
		if (item.kind === "tool_call" && item.status === "canceled") {
			canceledToolIds.add(item.id);
			continue;
		}
		if (
			item.kind === "user_message" &&
			(item as UserMessage).discarded &&
			userStopOf(item, harness)
		)
			hiddenStopKeys.add(replayKey(item.id));
	}
	const queued = deriveQueuedPrompts(snapshot)
		.sort((a, b) => a.startedAtMs - b.startedAtMs)
		.map((message) => message.content)
		.filter((content) => !isContinuePrompt(content));
	return {
		turn: failedLastTurn(snapshot),
		canceledToolIds,
		hiddenStopKeys,
		queued,
	};
}

/** A turn that ended without the user asking stays visible in the session that replaces it. */
function failedLastTurn(snapshot: SessionSnapshot): Turn | null {
	const last = deriveTimeline(snapshot).at(-1)?.turn;
	if (last?.status === "failed") return last;
	return last?.status === "interrupted" && last.error?.kind === "host_stopped"
		? last
		: null;
}

export const listSessionsCommandSchema = listSessionsInputSchema
	.omit({ workspaceId: true })
	.extend({ scopeId: z.string().min(1).optional() });
export type ListSessionsCommandInput = z.input<
	typeof listSessionsCommandSchema
>;

export const discoverSessionsCommandSchema = discoverSessionsInputSchema
	.omit({ workspaceId: true })
	.extend({
		scopeId: z.string().min(1),
		cwd: z.string().min(1),
	});
export type DiscoverSessionsCommandInput = z.input<
	typeof discoverSessionsCommandSchema
>;

export type CreateSessionResult = {
	sessionId: string;
	epoch: string;
};

export type GetSessionResult = {
	recovery?: "resume" | "resend";
	session: ChatSessionRow | null;
	cursor: Cursor | null;
	/**
	 * Whether a harness process is still behind this session. The stored row
	 * outlives the process — after a host restart it still reads "idle" — so a
	 * caller that wants to prompt has to ask this, not the status.
	 */
	live: boolean;
	/** For a dead session, why it died, when the journal says. */
	lastError?: string;
};

export type ResumeSessionInput = Omit<
	UnfinishedSession,
	"sessionId" | "interrupted"
> & {
	cwd: string;
	/** Stable across retries of this resume; derived from the source when omitted. */
	commandId?: string;
	accountConfirmed?: boolean;
	/** The cut-off session this one continues, whose ending it carries over. */
	replacesSessionId?: string;
	/** The chat this one continues; its agent config is launched again. */
	sourceSessionId?: string;
};

/** A chat whose journal is already here (imported from another host) brought back to life. */
export type ContinueSessionInput = {
	restoreQueue?: boolean;
	strict?: boolean;
	sessionId: string;
	cwd: string;
	harnessSessionId: string;
	agentConfigId?: string;
	terminalId?: string;
};

type ResumedChat = {
	scopeId: string;
	terminalId: string;
	sessionId: string;
	harness: string;
	harnessSessionId: string;
	pending: {
		prompts: RecoveryPromptOffer[];
		pausedPrompts: RecoveryPromptOffer[];
	} | null;
};

export type GetQueueResult = QueueState & { live: boolean };

export type RecoveryPromptOffer = {
	operationId?: string;
	itemId?: string;
	clientId?: string;
	content: UserContent[];
	paused: boolean;
};

/**
 * Work a stopped chat still owes its user. `pending` prompts never reached
 * the agent and are safe to run on resume; `uncertain` ones may already have
 * run, so only an explicit user choice may resend or drop them.
 */
export type RecoveryOffer = {
	sessionId: string;
	scopeId: string;
	harness: string;
	harnessSessionId: string | null;
	agentConfigId: string | null;
	epoch: string;
	title: string | null;
	supported: boolean;
	interrupted: boolean;
	pending: RecoveryPromptOffer[];
	uncertain: RecoveryPromptOffer[];
	blockedReason?: string;
};

export type ResumeRecoveredSessionInput = {
	/** Set by a per-chat host confirmation, never by bulk recovery. */
	accountConfirmed?: boolean;
	startFresh?: boolean;
	resendConfirmed?: boolean;
	sessionId: string;
	cwd: string;
	/** At most one synthetic continue per interrupted turn. */
	sendContinue?: boolean;
};

export type ChatSessionListEntry = ChatSessionRow & {
	live: boolean;
	terminalId: string | null;
	/** Null for a root chat; absent only from hosts that predate the field. */
	parentSessionId?: string | null;
	parentItemId?: string | null;
};

export type ChatCommands = {
	createSession(input: CreateSessionCommandInput): CreateSessionResult;
	resumeSession(input: ResumeSessionInput): CreateSessionResult;
	continueSession(input: ContinueSessionInput): CreateSessionResult;
	prompt(input: PromptInput, retryOfOperationId?: string): PromptResult;
	removeQueuedPrompt(input: QueuedPromptInput): void;
	steerQueuedPrompt(input: QueuedPromptInput): void;
	updateQueuedPrompt(input: UpdateQueuedPromptInput): void;
	resumeQueue(input: ResumeQueueInput): void;
	respondToUsageLimit(input: RespondToUsageLimitInput): void;
	cancelTurn(input: CancelTurnInput): void;
	stopBackgroundTask(input: StopBackgroundTaskInput): Promise<boolean>;
	steerSubagent(input: SteerSubagentInput): Promise<boolean>;
	backgroundSubagent(input: BackgroundSubagentInput): Promise<boolean>;
	respondToApproval(input: RespondToApprovalInput): void;
	setMode(input: SetModeInput): Promise<void>;
	setConfigOption(input: SetConfigOptionInput): void | Promise<void>;
	closeSession(input: CloseSessionInput): Promise<void>;
	closeScope(scopeId: string): Promise<void>;
	canRelaunchSession(sessionId: string): boolean;
	relaunchSession(sessionId: string): Promise<boolean>;
	forkSession(
		input: ForkSessionCommandInput,
	): Promise<CreateSessionResult | null>;
	rewindSession(input: RewindSessionCommandInput): Promise<CreateSessionResult>;
	getSession(input: GetSessionInput): GetSessionResult;
	getTurnChanges(
		input: GetTurnChangesInput & { cwd: string },
	): Promise<TurnChanges | null>;
	undoTurnFiles(
		input: UndoTurnFilesInput & { cwd: string },
	): Promise<TurnUndoResult>;
	getQueue(input: GetSessionInput): GetQueueResult;
	listSessions(input: ListSessionsCommandInput): ChatSessionListEntry[];
	discoverSessions(
		input: DiscoverSessionsCommandInput,
	): Promise<DiscoverSessionsResult>;
	getItems(input: z.input<typeof getItemsInputSchema>): PageResult;
	getOutline(input: z.input<typeof getOutlineInputSchema>): OutlineResult;
	getItemBodies(
		input: z.input<typeof getItemBodiesInputSchema>,
	): ItemBodiesResult;
	listRecoveryOffers(input?: { scopeId?: string }): RecoveryOffer[];
	discardRecoveryOperation(input: {
		operationId: string;
	}): ChatOperationRow | null;
	resumeRecoveredSession(
		input: ResumeRecoveredSessionInput,
	): CreateSessionResult;
	operationsForSession(sessionId: string): ChatOperationRow[];
};

export type OutlineResult =
	| { ok: true; outline: SessionOutline }
	| { ok: false; reset: ChatResetReason };

export type ItemBodiesResult =
	| { ok: true; items: StoredItem[] }
	| { ok: false; reset: ChatResetReason };

export type CommandsOptions = {
	identityRevision?: (
		harness: string,
		agentConfigId: string | null,
	) => string | null;
	journal: ChatJournal;
	db: ChatDb;
	sessions: ChatSessionStore;
	live: LiveSessionRegistry;
	checkpoints?: ChatCheckpoints;
	dedupe: { run<T>(commandId: string, execute: () => T): T };
	operations?: OperationStore;
	takeovers?: TakeoverStore;
	mintSessionId?: () => string;
	subagentItems?: SubagentItems;
	selections?: SelectionMemory;
};

const MAX_CACHED_REPLAY_EVENTS = 20_000;

type SubagentParent = { parentSessionId: string; parentItemId: string };

function subagentParents(
	db: ChatDb,
	rows: readonly ChatSessionRow[],
): Map<string, SubagentParent> {
	const parents = new Map<string, SubagentParent>();
	if (rows.length === 0) return parents;
	const scopeOf = new Map(rows.map((row) => [row.sessionId, row.scopeId]));
	const ids = [...scopeOf.keys()];
	for (const link of db
		.select({
			childSessionId: chatSubagentLinks.childSessionId,
			parentSessionId: chatSubagentLinks.parentSessionId,
			parentItemId: chatSubagentLinks.parentItemId,
			scopeId: chatSubagentLinks.scopeId,
		})
		.from(chatSubagentLinks)
		.where(inArray(chatSubagentLinks.childSessionId, ids))
		.all()) {
		if (scopeOf.get(link.childSessionId) !== link.scopeId) continue;
		parents.set(link.childSessionId, {
			parentSessionId: link.parentSessionId,
			parentItemId: link.parentItemId,
		});
	}
	return parents;
}

function explicitSelections(input: ChatSelections): ChatSelections {
	return {
		...(input.modelId ? { modelId: input.modelId } : {}),
		...(input.effortId ? { effortId: input.effortId } : {}),
		...(input.modeId ? { modeId: input.modeId } : {}),
		...(input.fast ? { fast: input.fast } : {}),
	};
}

export function createCommands(options: CommandsOptions): ChatCommands {
	// A pick that settles after a newer one from the same chat has been saved is stale.
	let lastPick = 0;
	const savedPicks = new Map<string, number>();
	const pickOrder = () => ++lastPick;
	const rememberTaken = (
		live: { sessionId: string; harness: string },
		category: SelectionCategory,
		value: string,
		order: number,
	) => {
		if (
			category === "mode" &&
			(value === AGENT_DEFAULT_MODE || !isStartingMode(value))
		) {
			return;
		}
		const key = `${live.sessionId}:${category}`;
		if ((savedPicks.get(key) ?? 0) > order) return;
		savedPicks.set(key, order);
		options.selections?.remember(live.harness, category, value);
	};
	const turnAnchors = (
		sessionId: string,
		anchorItemIds: string[] | undefined,
	): TurnAnchors => {
		const harnessSessionId =
			options.sessions.get(sessionId)?.harnessSessionId ?? undefined;
		return harnessSessionId && anchorItemIds
			? { harnessSessionId, anchorItemIds }
			: {};
	};

	const mintSessionId = options.mintSessionId ?? randomUUID;
	const subagentItems = options.subagentItems ?? new SubagentItems(options.db);
	const operations = options.operations ?? new OperationStore(options.db);
	const takeovers = options.takeovers ?? new TakeoverStore(options.db);
	const runControl = <T>(
		kind: string,
		input: { commandId: string; sessionId: string },
		execute: () => T,
	): T => {
		const dedupeKey = `${kind}:${input.commandId}`;
		const { operation, created } = operations.record({
			dedupeKey,
			kind,
			sessionId: input.sessionId,
			scopeId: options.sessions.get(input.sessionId)?.scopeId,
			payload: { digest: payloadDigest(input) },
		});
		const stored = operations.result<{ async: boolean; value?: unknown }>(
			operation,
		);
		if (stored)
			return (stored.async ? Promise.resolve(stored.value) : stored.value) as T;
		return options.dedupe.run(dedupeKey, () => {
			if (!created && operation.state !== "pending")
				throw new OperationConflictError(dedupeKey, "uncertain");
			operations.mark(operation.operationId, "dispatched");
			const complete = (value: unknown, async: boolean) => {
				operations.complete(operation.operationId, {
					result: { value, async },
					state: "settled",
				});
				return value;
			};
			const failed = (error: unknown): never => {
				operations.mark(operation.operationId, "uncertain", "delivery_unknown");
				throw error;
			};
			try {
				const result = execute();
				if (result instanceof Promise)
					return result.then((value) => complete(value, true), failed) as T;
				complete(result, false);
				return result;
			} catch (error) {
				return failed(error);
			}
		});
	};
	const assertIdentity = (row: ChatSessionRow) => {
		if (!options.identityRevision) return;
		const recorded = operations.identityRevision(row.sessionId, row.epoch);
		const current = options.identityRevision(row.harness, row.agentConfigId);
		if (!current || (recorded && recorded !== current)) {
			throw new Error(
				`chat session ${row.sessionId} runs under a different agent config`,
			);
		}
	};
	const inFlight = new Map<string, Promise<unknown>>();
	const runOnce = <T>(key: string, execute: () => Promise<T>): Promise<T> => {
		const existing = inFlight.get(key);
		if (existing) return existing as Promise<T>;
		const promise = execute().finally(() => inFlight.delete(key));
		inFlight.set(key, promise);
		return promise;
	};
	const reconcileOperations = (sessionId?: string) =>
		operations.reconcile({
			sessionId,
			isLive: (sessionId) => {
				const live = options.live.get(sessionId);
				return live !== null && live.state.status !== "dead";
			},
		});

	const replays = new Map<
		string,
		{ epoch: string; seq: number; snapshot: SessionSnapshot }
	>();
	const replaySession = (
		sessionId: string,
	):
		| { ok: true; snapshot: SessionSnapshot }
		| { ok: false; reset: ChatResetReason } => {
		const session = options.sessions.get(sessionId);
		if (!session) return { ok: false, reset: "session_not_found" };
		const seq = latestSeq(options.db, sessionId, session.epoch);
		const cached = replays.get(sessionId);
		const base =
			cached && cached.epoch === session.epoch && cached.seq <= seq
				? cached
				: null;
		if (base && base.seq === seq) {
			return { ok: true, snapshot: base.snapshot };
		}
		const replay = readSince(options.db, sessionId, {
			epoch: session.epoch,
			seq: base?.seq ?? 0,
		});
		if (!replay.ok) return replay;
		const snapshot = reduceMany(
			base?.snapshot ?? emptySnapshot(),
			replay.envelopes,
		);
		replays.delete(sessionId);
		replays.set(sessionId, {
			epoch: session.epoch,
			seq: replay.envelopes.at(-1)?.cursor.seq ?? base?.seq ?? 0,
			snapshot,
		});
		let cachedEvents = 0;
		for (const entry of replays.values()) cachedEvents += entry.seq;
		for (const [key, entry] of replays) {
			if (cachedEvents <= MAX_CACHED_REPLAY_EVENTS || key === sessionId) break;
			replays.delete(key);
			cachedEvents -= entry.seq;
		}
		if (cachedEvents > MAX_CACHED_REPLAY_EVENTS) replays.delete(sessionId);
		return { ok: true, snapshot };
	};

	/** A source chat on the default account passes `null`, so no other chat's config is inherited. */
	const sourceAgentConfig = (
		sourceSessionId: string | undefined,
	): { agentConfigId?: string | null } => {
		const source = sourceSessionId
			? options.sessions.get(sourceSessionId)
			: null;
		return source ? { agentConfigId: source.agentConfigId ?? null } : {};
	};
	const runsConfig = (
		sessionId: string,
		agentConfigId: string | null | undefined,
	): boolean =>
		agentConfigId === undefined ||
		(options.sessions.get(sessionId)?.agentConfigId ?? null) === agentConfigId;
	const running = (sessionId: string): boolean => {
		const live = options.live.get(sessionId);
		return live !== null && live.state.status !== "dead";
	};
	const relaunchable = (sessionId: string) => {
		const live = options.live.get(sessionId);
		if (!live || !options.sessions.get(sessionId)) return null;
		const { status, harnessSessionId, backgroundTasks, usageLimit } =
			live.state;
		if (status === "dead" || status === "starting") return null;
		if (!harnessSessionId || !live.cwd) return null;
		if (live.busy || (backgroundTasks?.length ?? 0) > 0) return null;
		if (live.queuedCount > 0 && !usageLimit) return null;
		return { live, cwd: live.cwd, harnessSessionId, limited: !!usageLimit };
	};
	const heldForRelaunch = new Map<string, UserContent[][]>();
	const promptHeldForRelaunch = (sessionId: string): void => {
		const prompts = heldForRelaunch.get(sessionId);
		if (!prompts) return;
		options.live.require(sessionId).promptOnceStarted(prompts, [], () => {
			heldForRelaunch.delete(sessionId);
		});
	};
	const openOnAgentSession = (
		input: z.output<typeof createSessionCommandSchema>,
	): ChatSessionRow[] => {
		const harnessSessionId = input.resume?.harnessSessionId;
		if (!harnessSessionId) return [];
		return options.sessions
			.listByScope(input.scopeId)
			.filter(
				(row) =>
					!row.closedAt &&
					row.harness === input.harness &&
					row.harnessSessionId === harnessSessionId,
			);
	};

	const closeChat = async (
		sessionId: string,
		{ userClosed = false } = {},
	): Promise<void> => {
		const wasLive = options.live.get(sessionId) !== null;
		takeovers.releaseByOwner(sessionId);
		options.sessions.markClosed(sessionId, { byUser: userClosed });
		replays.delete(sessionId);
		heldForRelaunch.delete(sessionId);
		subagentItems.forget(sessionId);
		for (const category of SELECTION_CATEGORIES) {
			savedPicks.delete(`${sessionId}:${category}`);
		}
		try {
			await options.live.dispose(sessionId);
		} finally {
			if (wasLive) options.journal.announce(sessionId);
		}
	};

	const retireStopped = (
		sharing: readonly ChatSessionRow[],
		keptSessionId: string,
	): void => {
		for (const row of sharing) {
			if (row.sessionId === keptSessionId || running(row.sessionId)) continue;
			void closeChat(row.sessionId).catch((error: unknown) =>
				console.warn(
					`[chat-runtime] could not close ${row.sessionId}, which ${keptSessionId} now resumes`,
					error,
				),
			);
		}
	};

	/**
	 * A source that carries a native session or queued work retires only once
	 * its successor has actually started.
	 */
	const retireAfterStart = (
		keptSessionId: string,
		sharing: readonly ChatSessionRow[],
		attempt?: TakeoverAttempt,
		carriedSessionId?: string,
	): void => {
		const keptConfigId =
			options.sessions.get(keptSessionId)?.agentConfigId ?? null;
		const bound = sharing.filter(
			(row) =>
				(row.harnessSessionId !== null || row.queuedCount > 0) &&
				(row.agentConfigId ?? null) === keptConfigId,
		);
		const unbound = sharing.filter(
			(row) =>
				row.harnessSessionId === null &&
				row.queuedCount === 0 &&
				!operations
					.listForSession(row.sessionId)
					.some(
						(op) =>
							op.kind === "prompt" &&
							op.state !== "discarded" &&
							op.state !== "settled",
					),
		);
		retireStopped(unbound, keptSessionId);
		if (bound.length === 0 && !attempt) return;
		const live = options.live.get(keptSessionId);
		if (!live) {
			if (attempt) takeovers.block(attempt, "start_failed");
			return;
		}
		const finish = (started: boolean) => {
			if (!started) {
				if (attempt) takeovers.block(attempt, "start_failed");
				return;
			}
			if (attempt && !takeovers.confirm(attempt)) return;
			reconcileOperations();
			retireStopped(
				bound.filter((row) => {
					if (row.sessionId === keptSessionId) return false;
					const offer = buildOffer(row)?.offer;
					if (!offer) return true;
					if (
						offer.uncertain.length ||
						offer.pending.some((entry) => !entry.itemId)
					)
						return false;
					return !offer.pending.length || row.sessionId === carriedSessionId;
				}),
				keptSessionId,
			);
		};
		if (live.hasStarted !== null) finish(live.hasStarted);
		else void live.whenStarted().then(finish);
	};

	const confirmLeaseOnStart = (
		sessionId: string,
		attempt: TakeoverAttempt,
	): void => {
		const live = options.live.get(sessionId);
		if (!live) {
			takeovers.block(attempt, "start_failed");
			return;
		}
		const finish = (started: boolean) => {
			if (started) takeovers.confirm(attempt);
			else takeovers.block(attempt, "start_failed");
		};
		if (live.hasStarted !== null) finish(live.hasStarted);
		else void live.whenStarted().then(finish);
	};

	const acquireTakeover = (input: {
		scopeId: string;
		harness: string;
		agentConfigId: string | null;
		harnessSessionId: string;
		ownerSessionId: string;
		predecessorSessionId?: string | null;
	}): TakeoverAttempt => {
		const identityRevision = options.identityRevision?.(
			input.harness,
			input.agentConfigId,
		);
		options.live.assertNativeAvailable({ ...input, identityRevision });
		return takeovers.acquire({
			leaseKey: takeoverLeaseKey({ ...input, identityRevision }),
			ownerSessionId: input.ownerSessionId,
			predecessorSessionId: input.predecessorSessionId ?? null,
			agentConfigId: input.agentConfigId,
		});
	};

	/** Proven empty from its own journal: no items, no turns, nothing queued. */
	const provenUnused = (sessionId: string): boolean => {
		const replay = replaySession(sessionId);
		if (!replay.ok) return false;
		return (
			replay.snapshot.items.size === 0 &&
			deriveTimeline(replay.snapshot).length === 0 &&
			deriveQueuedPrompts(replay.snapshot).length === 0
		);
	};

	/**
	 * Proven never used only with positive local evidence: a bound chat was
	 * minted here by a fresh (non-resume) create, every bound journal is
	 * empty, and no bound chat has work in flight or arrived by resume. A
	 * native session used outside this host leaves no such evidence.
	 */
	const provenUnusedNative = (input: {
		scopeId: string;
		harness: string;
		harnessSessionId: string;
		agentConfigId: string | null;
	}): boolean => {
		const rows = options.sessions
			.listByHarnessSession(
				input.scopeId,
				input.harness,
				input.harnessSessionId,
			)
			.filter((row) => (row.agentConfigId ?? null) === input.agentConfigId);
		if (rows.length === 0) return false;
		let mintedHere = false;
		for (const row of rows) {
			if (!provenUnused(row.sessionId)) return false;
			const sessionOperations = operations.listForSession(row.sessionId);
			const creates = sessionOperations.filter(
				(operation) => operation.kind === "createSession",
			);
			if (creates.length === 0) return false;
			for (const create of creates) {
				const payload = operations.payload<{ resume?: unknown }>(create);
				if (payload.resume != null) return false;
				mintedHere = true;
			}
			if (
				sessionOperations.some(
					(operation) =>
						operation.kind === "prompt" &&
						["pending", "dispatched", "uncertain"].includes(operation.state),
				)
			) {
				return false;
			}
		}
		return mintedHere;
	};

	/**
	 * Strict resume unless the local journals prove the native session was
	 * created but never used. An explicit caller choice only counts then.
	 */
	const effectiveStrict = (input: {
		scopeId: string;
		harness: string;
		harnessSessionId: string;
		agentConfigId: string | null;
		requested?: boolean;
	}): boolean => {
		if (provenUnusedNative(input)) return input.requested ?? false;
		return true;
	};

	const resumedByTerminal = new Map<string, ResumedChat>();
	const resumedFor = (
		input: z.output<typeof createSessionCommandSchema>,
	): ResumedChat | null => {
		if (!input.terminalId || !input.resume) return null;
		const resumed = resumedByTerminal.get(input.terminalId);
		if (
			!resumed ||
			resumed.scopeId !== input.scopeId ||
			resumed.harness !== input.harness ||
			resumed.harnessSessionId !== input.resume.harnessSessionId
		) {
			return null;
		}
		return resumed;
	};
	const handOff = (resumed: ResumedChat): CreateSessionResult | null => {
		const row = options.sessions.get(resumed.sessionId);
		const live = options.live.get(resumed.sessionId);
		if (!row || !live || live.state.status === "dead") return null;
		if (!resumed.pending) resumedByTerminal.delete(resumed.terminalId);
		return { sessionId: resumed.sessionId, epoch: row.epoch };
	};
	const sendPending = (resumed: ResumedChat, sessionId: string): void => {
		const pending = resumed.pending;
		if (!pending) {
			resumedByTerminal.delete(resumed.terminalId);
			return;
		}
		resumed.sessionId = sessionId;
		for (const entry of [...pending.prompts, ...pending.pausedPrompts]) {
			if (entry.operationId)
				operations.bindSession(entry.operationId, sessionId);
		}
		options.live
			.require(sessionId)
			.promptOnceStarted(pending.prompts, pending.pausedPrompts, () => {
				resumed.pending = null;
			});
	};

	const lastErrorNotice = (sessionId: string): string | null => {
		const replay = replaySession(sessionId);
		if (!replay.ok) return null;
		let latest: { at: number; text: string } | null = null;
		for (const { item } of replay.snapshot.items.values()) {
			if (item.kind !== "notice") continue;
			const notice = item as { noticeKind?: string; text?: string };
			if (notice.noticeKind !== "error" || !notice.text) continue;
			if (!latest || item.startedAtMs >= latest.at) {
				latest = { at: item.startedAtMs, text: notice.text };
			}
		}
		return latest?.text ?? null;
	};

	const listSessions = (
		input: ListSessionsCommandInput,
	): ChatSessionListEntry[] => {
		const parsed = listSessionsCommandSchema.parse(input);
		const rows = parsed.scopeId
			? options.sessions.listByScope(parsed.scopeId)
			: options.sessions.list();
		const listed = sessionsTitled(rows, parsed.query).slice(0, parsed.limit);
		const parents = subagentParents(options.db, listed);
		return listed.map((row) => {
			const live = options.live.get(row.sessionId);
			const parent = parents.get(row.sessionId);
			return {
				...row,
				live: live !== null,
				terminalId: live?.terminalId ?? null,
				parentSessionId: parent?.parentSessionId ?? null,
				parentItemId: parent?.parentItemId ?? null,
			};
		});
	};

	/**
	 * A resumed chat keeps the agent config it ran under, so it reopens on the
	 * same account even when the caller only names the harness.
	 */
	const launchedAgentConfigId = (
		input: z.output<typeof createSessionCommandSchema>,
		replacedRow: ChatSessionRow | null,
	): string | null => {
		if (input.agentConfigId !== undefined) return input.agentConfigId;
		if (!input.resume) return null;
		if (
			replacedRow?.scopeId === input.scopeId &&
			replacedRow.harness === input.harness &&
			replacedRow.harnessSessionId === input.resume.harnessSessionId
		)
			return replacedRow.agentConfigId ?? null;
		const sharing = options.sessions.listByHarnessSession(
			input.scopeId,
			input.harness,
			input.resume.harnessSessionId,
		);
		const configs = new Set(sharing.map((row) => row.agentConfigId ?? null));
		if (configs.size > 1) {
			throw new Error(
				`native session ${input.resume.harnessSessionId} has more than one agent config in this workspace; resume the chat it belongs to`,
			);
		}
		return sharing[0]?.agentConfigId ?? null;
	};

	/** A chat resumed in place of another takes over the tab that showed it. */
	const inheritedTerminalId = (
		input: z.output<typeof createSessionCommandSchema>,
		replacedRow: ChatSessionRow | null,
	): string | null =>
		replacedRow?.scopeId === input.scopeId && !replacedRow.closedByUser
			? (replacedRow.launchTerminalId ?? null)
			: null;

	/**
	 * A chat whose agent only stopped, with nothing a replacement would carry
	 * over, continues under its own id and title instead of being replaced.
	 */
	const stoppedAsItWas = (
		input: z.output<typeof createSessionCommandSchema>,
		row: ChatSessionRow,
		selections: ChatSelections,
	): boolean => {
		if (
			row.closedByUser ||
			row.harness !== input.harness ||
			row.harnessSessionId !== input.resume?.harnessSessionId ||
			running(row.sessionId) ||
			launchedAgentConfigId(input, row) !== (row.agentConfigId ?? null)
		)
			return false;
		const asked = explicitSelections(input);
		if (
			(Object.keys(asked) as (keyof ChatSelections)[]).some(
				(key) => asked[key] !== selections[key],
			)
		)
			return false;
		const replay = replaySession(row.sessionId);
		if (!replay.ok) return false;
		const carried = carriedFrom(replay.snapshot, input.harness);
		return carried.turn === null && carried.queued.length === 0;
	};

	type QueuedEntry = {
		item: UserMessage;
		turnId: string;
		operationId?: string;
		content: UserContent[];
	};

	const buildOffer = (
		row: ChatSessionRow,
	): { offer: RecoveryOffer; queued: QueuedEntry[] } | null => {
		if (row.closedAt) return null;
		const live = options.live.get(row.sessionId);
		if (live && live.state.status !== "dead") return null;
		const supported = options.live.supports(row.harness);
		const recorded = operations.listForSession(row.sessionId);
		const open = recorded.filter((operation) =>
			["pending", "dispatched", "uncertain", "blocked"].includes(
				operation.state,
			),
		);
		const base = {
			sessionId: row.sessionId,
			scopeId: row.scopeId,
			harness: row.harness,
			harnessSessionId: row.harnessSessionId,
			agentConfigId: row.agentConfigId,
			epoch: row.epoch,
			title: row.title,
			supported,
		};
		const replay = replaySession(row.sessionId);
		if (!replay.ok) {
			if (open.length === 0 && row.queuedCount === 0) return null;
			return {
				offer: {
					...base,
					interrupted: false,
					pending: [],
					uncertain: [],
					blockedReason: replay.reset,
				},
				queued: [],
			};
		}
		const snapshot = replay.snapshot;
		const pausedQueue = snapshot.session?.queuePaused === true;
		const discardedItemIds = new Set(
			recorded.flatMap((operation) =>
				operation.state === "discarded" && operation.itemId
					? [operation.itemId]
					: [],
			),
		);
		const queued: QueuedEntry[] = [];
		const byItemId = new Map(
			open.filter((o) => o.itemId).map((o) => [o.itemId as string, o]),
		);
		for (const stored of snapshot.items.values()) {
			const item = stored.item as UserMessage;
			if (
				item.kind === "user_message" &&
				item.queued === true &&
				!item.discarded &&
				!discardedItemIds.has(item.id)
			) {
				const operation = byItemId.get(item.id);
				const content = operation
					? operations.payload<{ content?: UserContent[] }>(operation).content
					: undefined;
				queued.push({
					item,
					turnId: stored.turnId,
					operationId: operation?.operationId,
					content: content ?? item.content,
				});
			}
		}
		queued.sort((a, b) => a.item.startedAtMs - b.item.startedAtMs);
		type Timed = { at: number; entry: RecoveryPromptOffer };
		const pending: Timed[] = queued.map(({ item }) => ({
			at: item.startedAtMs,
			entry: {
				...(byItemId.get(item.id)
					? { operationId: byItemId.get(item.id)?.operationId }
					: {}),
				itemId: item.id,
				...(item.clientId ? { clientId: item.clientId } : {}),
				content: item.content,
				paused: pausedQueue,
			},
		}));
		const uncertain: RecoveryPromptOffer[] = [];
		let blockedReason: string | undefined;
		for (const operation of open) {
			if (operation.kind !== "prompt") continue;
			const payload = operations.payload<{
				content?: UserContent[];
				paused?: boolean;
			}>(operation);
			if (!payload.content) continue;
			if (operation.state === "uncertain") {
				uncertain.push({
					operationId: operation.operationId,
					...(operation.itemId ? { itemId: operation.itemId } : {}),
					...(operation.clientId ? { clientId: operation.clientId } : {}),
					content: payload.content,
					paused: false,
				});
			} else if (operation.state === "blocked") {
				blockedReason ??= operation.blockedReason ?? "blocked";
			} else if (!operation.itemId) {
				pending.push({
					at: operation.createdAt,
					entry: {
						operationId: operation.operationId,
						...(operation.clientId ? { clientId: operation.clientId } : {}),
						content: payload.content,
						paused: payload.paused ?? pausedQueue,
					},
				});
			}
		}
		pending.sort((a, b) => a.at - b.at);
		const lastTurn = deriveTimeline(snapshot).at(-1)?.turn;
		const work = withoutWaitingContinues({
			interrupted:
				(lastTurn?.status === "interrupted" &&
					lastTurn.error?.kind === "host_stopped") ||
				lastTurn?.status === "running",
			prompts: pending
				.filter((p) => !p.entry.paused)
				.map((p) => p.entry.content),
			pausedPrompts: pending
				.filter((p) => p.entry.paused)
				.map((p) => p.entry.content),
		});
		const keptPending = pending
			.map((p) => p.entry)
			.filter((entry) => !isContinuePrompt(entry.content));
		const keptIds = new Set(
			keptPending.flatMap((entry) => (entry.itemId ? [entry.itemId] : [])),
		);
		if (row.harnessSessionId) {
			const lease = takeovers.get(
				takeoverLeaseKey({
					scopeId: row.scopeId,
					harness: row.harness,
					agentConfigId: row.agentConfigId,
					identityRevision: operations.identityRevision(
						row.sessionId,
						row.epoch,
					),
					harnessSessionId: row.harnessSessionId,
				}),
			);
			if (
				lease?.state === "blocked" &&
				lease.ownerSessionId === row.sessionId
			) {
				blockedReason ??= lease.blockedReason ?? "start_failed";
			}
		}
		if (
			keptPending.length === 0 &&
			uncertain.length === 0 &&
			!work.interrupted &&
			!blockedReason
		) {
			return null;
		}
		if (!supported) blockedReason ??= "provider_unavailable";
		if (!row.harnessSessionId) {
			const unbound =
				snapshot.turns.size === 0 &&
				[...snapshot.items.values()].every(
					({ item }) => item.kind === "user_message" || item.kind === "notice",
				) &&
				recorded.some(
					(op) =>
						op.kind === "createSession" &&
						operations.result<CreateSessionResult>(op)?.epoch === row.epoch &&
						!operations.payload<{ resume?: unknown }>(op).resume,
				);
			blockedReason ??= unbound ? "unbound_startup" : "native_session_unknown";
		}
		return {
			offer: {
				...base,
				interrupted: work.interrupted,
				pending: keptPending,
				uncertain,
				...(blockedReason ? { blockedReason } : {}),
			},
			queued: queued.filter(({ item }) => keptIds.has(item.id)),
		};
	};

	const commands: ChatCommands = {
		createSession(input) {
			const parsedInput = createSessionCommandSchema.parse(input);
			const { commandId: _commandId, ...payload } = parsedInput;
			const dedupeKey = `createSession:${parsedInput.commandId}`;
			const known = operations.getByDedupeKey(dedupeKey);
			const boundSessionId =
				known?.sessionId ?? parsedInput.sessionId ?? mintSessionId();
			const { operation, created } = operations.record({
				dedupeKey,
				kind: "createSession",
				sessionId: boundSessionId,
				scopeId: parsedInput.scopeId,
				payload,
			});
			const ensureRunning = (
				result: CreateSessionResult,
			): CreateSessionResult => {
				if (running(result.sessionId)) return result;
				const row = options.sessions.get(result.sessionId);
				if (row?.harnessSessionId && !row.closedByUser) {
					try {
						return commands.continueSession({
							sessionId: result.sessionId,
							cwd: parsedInput.cwd,
							harnessSessionId: row.harnessSessionId,
						});
					} catch (error) {
						console.warn(
							`[chat-runtime] could not restart ${result.sessionId} for a replayed create`,
							error,
						);
					}
				}
				return result;
			};
			if (!created) {
				const stored = operations.result<CreateSessionResult>(operation);
				if (stored && options.sessions.get(stored.sessionId)) {
					return ensureRunning(stored);
				}
				const row = operation.sessionId
					? options.sessions.get(operation.sessionId)
					: null;
				if (row && operation.state !== "blocked") {
					const result = { sessionId: row.sessionId, epoch: row.epoch };
					operations.complete(operation.operationId, {
						result,
						state: "settled",
					});
					return ensureRunning(result);
				}
				if (operation.state === "blocked") {
					operations.mark(operation.operationId, "pending");
				}
			}
			const parsed = { ...parsedInput, sessionId: boundSessionId };
			const executeCreate = (): CreateSessionResult => {
				const launched =
					parsed.reuseLaunchChat && parsed.terminalId && !parsed.resume
						? options.sessions.findByLaunchTerminal(
								parsed.scopeId,
								parsed.terminalId,
							)
						: null;
				if (launched) assertIdentity(launched);
				if (
					launched &&
					(launched.harness !== parsed.harness ||
						!runsConfig(launched.sessionId, parsed.agentConfigId))
				) {
					throw new Error(
						`chat session ${launched.sessionId} runs under a different agent config`,
					);
				}
				if (launched && running(launched.sessionId))
					return { sessionId: launched.sessionId, epoch: launched.epoch };
				if (launched?.harnessSessionId)
					return commands.continueSession({
						sessionId: launched.sessionId,
						cwd: parsed.cwd,
						harnessSessionId: launched.harnessSessionId,
						agentConfigId: launched.agentConfigId ?? undefined,
						terminalId: parsed.terminalId,
					});
				// Resolve the account before matching any live session, so a
				// resume for one config can never land on another's session.
				const replacedEarly = parsed.resume?.replacesSessionId;
				const replacedRowEarly = replacedEarly
					? options.sessions.get(replacedEarly)
					: null;
				const resumeConfigId = parsed.resume
					? launchedAgentConfigId(parsed, replacedRowEarly)
					: null;
				if (
					replacedRowEarly &&
					replacedRowEarly.scopeId === parsed.scopeId &&
					replacedRowEarly.harness === parsed.harness
				) {
					assertIdentity(replacedRowEarly);
					if (!replacedRowEarly.harnessSessionId) {
						reconcileOperations(replacedRowEarly.sessionId);
						if (
							operations
								.listOpen(replacedRowEarly.sessionId)
								.some((op) => op.kind === "prompt" && op.state === "uncertain")
						) {
							throw new Error(
								`chat session ${replacedRowEarly.sessionId} has no native session to resume`,
							);
						}
					}
				}
				if (
					replacedRowEarly &&
					(replacedRowEarly.agentConfigId ?? null) !== resumeConfigId &&
					parsed.resume?.harnessSessionId ===
						replacedRowEarly.harnessSessionId &&
					replacedRowEarly.harness === parsed.harness
				) {
					throw new Error(
						`chat session ${replacedRowEarly.sessionId} runs under a different agent config`,
					);
				}
				const runsResumeConfig = (sessionId: string): boolean =>
					parsed.resume
						? (options.sessions.get(sessionId)?.agentConfigId ?? null) ===
							resumeConfigId
						: runsConfig(sessionId, parsed.agentConfigId);
				const pending = resumedFor(parsed);
				// Recovery prompts stay with the account they were queued under.
				const resumed =
					pending && runsResumeConfig(pending.sessionId) ? pending : null;
				const prior = resumed && options.sessions.get(resumed.sessionId);
				if (prior) assertIdentity(prior);
				const handedOff = resumed && handOff(resumed);
				if (handedOff) return handedOff;
				const sharing = openOnAgentSession(parsed);
				for (const row of sharing)
					if (runsResumeConfig(row.sessionId)) assertIdentity(row);
				const alreadyRunning = sharing.find(
					(row) => running(row.sessionId) && runsResumeConfig(row.sessionId),
				);
				if (alreadyRunning) {
					if (resumed) sendPending(resumed, alreadyRunning.sessionId);
					const attempt = parsed.resume
						? acquireTakeover({
								scopeId: parsed.scopeId,
								harness: parsed.harness,
								agentConfigId: alreadyRunning.agentConfigId ?? null,
								harnessSessionId: parsed.resume.harnessSessionId,
								ownerSessionId: alreadyRunning.sessionId,
								predecessorSessionId: parsed.resume.replacesSessionId ?? null,
							})
						: undefined;
					retireAfterStart(alreadyRunning.sessionId, sharing, attempt);
					return {
						sessionId: alreadyRunning.sessionId,
						epoch: alreadyRunning.epoch,
					};
				}
				if (!options.live.supports(parsed.harness)) {
					throw new Error(`unknown harness ${parsed.harness}`);
				}
				if (
					parsed.resume &&
					!parsed.resume.strict &&
					!replacedEarly &&
					!resumed
				) {
					const queued = sharing.filter(
						(row) => runsResumeConfig(row.sessionId) && row.queuedCount > 0,
					);
					if (queued.length === 1 && queued[0]) {
						return commands.continueSession({
							sessionId: queued[0].sessionId,
							cwd: parsed.cwd,
							harnessSessionId: parsed.resume.harnessSessionId,
							terminalId: parsed.terminalId,
						});
					}
				}
				const replacedRow =
					replacedRowEarly?.scopeId === parsed.scopeId &&
					replacedRowEarly.harness === parsed.harness &&
					(!replacedRowEarly.harnessSessionId ||
						replacedRowEarly.harnessSessionId ===
							parsed.resume?.harnessSessionId) &&
					(replacedRowEarly.agentConfigId ?? null) === resumeConfigId
						? replacedRowEarly
						: null;
				const replaced = replacedRow?.sessionId;
				const replay =
					replaced && replacedRow?.scopeId === parsed.scopeId
						? replaySession(replaced)
						: null;
				const continued =
					replay?.ok && replacedRow?.harness === parsed.harness
						? sessionSelections(replay.snapshot.session)
						: null;
				const harnessSessionId = parsed.resume?.harnessSessionId;
				if (
					replaced &&
					replacedRow &&
					harnessSessionId &&
					continued &&
					!resumed &&
					stoppedAsItWas(parsed, replacedRow, continued)
				) {
					const kept = commands.continueSession({
						sessionId: replaced,
						strict: parsed.resume?.strict,
						cwd: parsed.cwd,
						harnessSessionId,
						agentConfigId: replacedRow.agentConfigId ?? undefined,
						terminalId:
							parsed.terminalId ??
							inheritedTerminalId(parsed, replacedRow) ??
							undefined,
					});
					retireAfterStart(replaced, sharing);
					return kept;
				}
				const { modeId: rememberedModeId, ...remembered } =
					options.selections?.get(parsed.harness) ?? {};
				const selections: ChatSelections = {
					...(parsed.resume ? {} : remembered),
					...(parsed.interactive && !continued && rememberedModeId
						? { modeId: rememberedModeId }
						: {}),
					...continued,
					...explicitSelections(parsed),
				};
				if (!selections.modeId && parsed.fallbackModeId) {
					selections.modeId = parsed.fallbackModeId;
				}
				const agentConfigId = parsed.resume
					? resumeConfigId
					: (parsed.agentConfigId ?? null);
				const terminalId =
					parsed.terminalId ?? inheritedTerminalId(parsed, replacedRow);
				const sessionId =
					parsed.sessionId && !options.sessions.get(parsed.sessionId)
						? parsed.sessionId
						: mintSessionId();
				const resume = parsed.resume
					? {
							...parsed.resume,
							strict: effectiveStrict({
								scopeId: parsed.scopeId,
								harness: parsed.harness,
								harnessSessionId: parsed.resume.harnessSessionId,
								agentConfigId,
								requested: parsed.resume.strict,
							}),
						}
					: undefined;
				const attempt =
					resume && harnessSessionId
						? acquireTakeover({
								scopeId: parsed.scopeId,
								harness: parsed.harness,
								agentConfigId,
								harnessSessionId,
								ownerSessionId: sessionId,
								predecessorSessionId:
									replaced ??
									sharing.find((row) => row.sessionId !== sessionId)
										?.sessionId ??
									null,
							})
						: undefined;
				const opened = options.journal.open({
					sessionId,
					scopeId: parsed.scopeId,
					harness: parsed.harness,
					agentConfigId,
					harnessSessionId: parsed.resume?.harnessSessionId,
					launchTerminalId: terminalId,
				});
				try {
					if (options.identityRevision) {
						const revision = options.identityRevision(
							parsed.harness,
							agentConfigId,
						);
						if (!revision)
							throw new Error(
								`chat session ${sessionId} runs under a different agent config`,
							);
						operations.bindIdentity(sessionId, opened.epoch, revision);
					}
					options.live.create(
						{
							sessionId,
							scopeId: parsed.scopeId,
							harness: parsed.harness,
							...(agentConfigId ? { agentConfigId } : {}),
							cwd: parsed.cwd,
							...selections,
							resume,
							...(terminalId ? { terminalId } : {}),
						},
						{
							modeUnconfirmed:
								replay?.ok && replay.snapshot.session?.modeUnconfirmed,
							checkIdentity: () => {
								const current = options.sessions.get(sessionId);
								if (current) assertIdentity(current);
							},
						},
					);
				} catch (error) {
					if (attempt) takeovers.block(attempt, "start_failed");
					options.journal.discard(sessionId);
					throw error;
				}
				if (parsed.rememberSelections && !parsed.resume) {
					const live = options.live.require(sessionId);
					const picks = explicitSelections(parsed);
					const order = pickOrder();
					void live.startSelections().then((taken) => {
						for (const category of SELECTION_CATEGORIES) {
							const key = selectionKey(category);
							const value = taken?.[key];
							if (picks[key] && value)
								rememberTaken(live, category, value, order);
						}
					});
				}
				if (replay?.ok) {
					options.live
						.require(sessionId)
						.carryFrom(carriedFrom(replay.snapshot, parsed.harness));
				}
				if (resumed) sendPending(resumed, sessionId);
				retireAfterStart(
					sessionId,
					launched ? [...sharing, launched] : sharing,
					attempt,
					replay?.ok ? replaced : undefined,
				);
				return { sessionId, epoch: opened.epoch };
			};
			try {
				const result = executeCreate();
				if (result.sessionId !== operation.sessionId) {
					operations.bindSession(operation.operationId, result.sessionId);
				}
				operations.complete(operation.operationId, {
					result,
					state: "settled",
				});
				return result;
			} catch (error) {
				operations.mark(operation.operationId, "blocked", "create_failed");
				throw error;
			}
		},

		resumeSession(input) {
			reconcileOperations();
			const sourceId = input.sourceSessionId ?? input.replacesSessionId;
			const source = sourceId ? options.sessions.get(sourceId) : null;
			if (source) assertIdentity(source);
			if (
				source &&
				(source.scopeId !== input.scopeId ||
					source.harness !== input.harness ||
					(source.harnessSessionId &&
						source.harnessSessionId !== input.harnessSessionId))
			) {
				throw new Error(
					`chat session ${source.sessionId} is bound to native session ${source.harnessSessionId}`,
				);
			}
			const commandId =
				input.commandId ??
				deterministicCommandId(
					`resume:${input.sourceSessionId ?? input.replacesSessionId ?? `${input.scopeId}:${input.harnessSessionId}`}:${JSON.stringify([input.prompts, input.pausedPrompts])}`,
				);
			const hasWork = input.prompts.length + input.pausedPrompts.length > 0;
			if (
				source &&
				hasWork &&
				operations
					.listOpen(source.sessionId)
					.some((op) => op.kind === "prompt" && op.state === "uncertain")
			) {
				throw new OperationConflictError(
					`resumeSession:${commandId}`,
					"uncertain",
				);
			}
			if (hasWork && options.identityRevision && !input.accountConfirmed) {
				throw new Error(
					`chat session ${sourceId ?? input.harnessSessionId} requires account confirmation`,
				);
			}
			const resumeOp = operations.record({
				dedupeKey: `resumeSession:${commandId}`,
				kind: "resumeSession",
				scopeId: input.scopeId,
				sessionId: sourceId,
				payload: {
					scopeId: input.scopeId,
					harness: input.harness,
					harnessSessionId: input.harnessSessionId,
					sourceId,
					terminalId: input.terminalId,
					cwd: input.cwd,
					...explicitSelections(input),
					promptsDigest: payloadDigest([input.prompts, input.pausedPrompts]),
				},
			}).operation;
			const previous = operations.result<CreateSessionResult>(resumeOp);
			if (previous) {
				const row = options.sessions.get(previous.sessionId);
				if (!row || row.closedAt || running(previous.sessionId))
					return previous;
				if (row.epoch !== previous.epoch)
					throw new OperationConflictError(resumeOp.dedupeKey);
				const offer = buildOffer(row)?.offer;
				if (offer?.pending.length && !offer.uncertain.length) {
					return this.resumeRecoveredSession({
						sessionId: row.sessionId,
						accountConfirmed: input.accountConfirmed,
						cwd: input.cwd,
					});
				}
				return previous;
			}
			const created = this.createSession({
				commandId,
				scopeId: input.scopeId,
				cwd: input.cwd,
				harness: input.harness,
				...sourceAgentConfig(input.sourceSessionId),
				...explicitSelections(input),
				terminalId: input.terminalId,
				resume: {
					harnessSessionId: input.harnessSessionId,
					...(hasWork ? { strict: true } : {}),
					...(input.replacesSessionId
						? { replacesSessionId: input.replacesSessionId }
						: {}),
				},
			});
			const dispatch: NonNullable<ResumedChat["pending"]> = {
				prompts: [],
				pausedPrompts: [],
			};
			const dispatchedIds: string[] = [];
			const recordPrompts = (
				contents: UserContent[][],
				paused: boolean,
				into: RecoveryPromptOffer[],
			) => {
				contents.forEach((content, index) => {
					const clientId = `resume-${commandId}-${paused ? "paused" : "ready"}-${index}`;
					const { operation, created: fresh } = operations.record({
						dedupeKey: `prompt:${deterministicCommandId(clientId)}`,
						kind: "prompt",
						sessionId: created.sessionId,
						scopeId: input.scopeId,
						clientId,
						payload: { clientId, content, paused },
					});
					if (operation.sessionId !== created.sessionId) {
						operations.bindSession(operation.operationId, created.sessionId);
					}
					if (fresh || (operation.state === "pending" && !operation.itemId)) {
						into.push({
							content,
							paused,
							clientId,
							operationId: operation.operationId,
						});
						dispatchedIds.push(operation.operationId);
					}
				});
			};
			recordPrompts(input.prompts, false, dispatch.prompts);
			recordPrompts(input.pausedPrompts, true, dispatch.pausedPrompts);
			const markDispatched = () => {
				for (const operationId of dispatchedIds) {
					operations.mark(operationId, "dispatched");
				}
			};
			if (!running(created.sessionId)) {
				this.continueSession({
					sessionId: created.sessionId,
					cwd: input.cwd,
					harnessSessionId: input.harnessSessionId,
				});
			}
			operations.bindSession(resumeOp.operationId, created.sessionId);
			operations.complete(resumeOp.operationId, {
				state: "settled",
				result: created,
			});
			if (!input.terminalId) {
				if (dispatch.prompts.length > 0 || dispatch.pausedPrompts.length > 0) {
					markDispatched();
					options.live
						.require(created.sessionId)
						.promptOnceStarted(dispatch.prompts, dispatch.pausedPrompts);
				}
				return created;
			}
			const resumed: ResumedChat = {
				scopeId: input.scopeId,
				terminalId: input.terminalId,
				sessionId: created.sessionId,
				harness: input.harness,
				harnessSessionId: input.harnessSessionId,
				pending: dispatch,
			};
			resumedByTerminal.set(input.terminalId, resumed);
			markDispatched();
			sendPending(resumed, created.sessionId);
			return created;
		},

		continueSession(input) {
			const session = options.sessions.get(input.sessionId);
			if (!session)
				throw new Error(`chat session ${input.sessionId} not found`);
			assertIdentity(session);
			if (
				session.harnessSessionId &&
				session.harnessSessionId !== input.harnessSessionId
			) {
				throw new Error(
					`chat session ${input.sessionId} is bound to native session ${session.harnessSessionId}, not ${input.harnessSessionId}`,
				);
			}
			if (
				input.agentConfigId !== undefined &&
				session.agentConfigId !== null &&
				session.agentConfigId !== input.agentConfigId
			) {
				throw new Error(
					`chat session ${input.sessionId} runs under a different agent config`,
				);
			}
			const agentConfigId =
				input.agentConfigId ?? session.agentConfigId ?? undefined;
			if (
				input.agentConfigId &&
				session.agentConfigId === null &&
				(options.identityRevision ||
					operations.identityRevision(session.sessionId, session.epoch))
			) {
				throw new Error(
					`chat session ${input.sessionId} runs under a different agent config`,
				);
			}
			const live = options.live.get(input.sessionId);
			if (live && live.state.status !== "dead") {
				return { sessionId: input.sessionId, epoch: session.epoch };
			}
			if (!options.live.supports(session.harness)) {
				throw new Error(`unknown harness ${session.harness}`);
			}
			let held: ReturnType<typeof buildOffer> = null;
			if (!input.restoreQueue) {
				reconcileOperations();
				held = buildOffer(session);
			}
			const attempt = acquireTakeover({
				scopeId: session.scopeId,
				harness: session.harness,
				agentConfigId: agentConfigId ?? null,
				harnessSessionId: input.harnessSessionId,
				ownerSessionId: input.sessionId,
			});
			// A chat moved from another host keeps the mode and model it had there.
			const replay = replaySession(input.sessionId);
			const selections = replay.ok
				? sessionSelections(replay.snapshot.session)
				: {};
			const strict =
				input.strict === true ||
				!provenUnusedNative({
					scopeId: session.scopeId,
					harness: session.harness,
					harnessSessionId: input.harnessSessionId,
					agentConfigId: agentConfigId ?? null,
				});
			const opened = options.journal.open({
				sessionId: input.sessionId,
				scopeId: session.scopeId,
				harness: session.harness,
				agentConfigId: agentConfigId ?? null,
				harnessSessionId: input.harnessSessionId,
			});
			if (
				options.identityRevision &&
				!operations.identityRevision(session.sessionId, opened.epoch)
			) {
				const revision = options.identityRevision(
					session.harness,
					agentConfigId ?? null,
				);
				if (!revision)
					throw new Error(
						`chat session ${session.sessionId} runs under a different agent config`,
					);
				operations.bindIdentity(session.sessionId, opened.epoch, revision);
			}
			if (session.closedAt) options.sessions.markOpen(input.sessionId);
			// Removes the dead entry at once, so `create` can take its id.
			if (live) {
				void options.live
					.dispose(input.sessionId)
					.catch((error: unknown) =>
						console.warn(
							`[chat-runtime] could not dispose the dead agent of ${input.sessionId}`,
							error,
						),
					);
			}
			try {
				const continued = options.live.create(
					{
						sessionId: input.sessionId,
						scopeId: session.scopeId,
						harness: session.harness,
						...(agentConfigId ? { agentConfigId } : {}),
						cwd: input.cwd,
						...selections,
						// The history is already in the journal: replaying it again would show it twice.
						resume: {
							harnessSessionId: input.harnessSessionId,
							quiet: true,
							strict,
						},
						terminalId: input.terminalId,
					},
					{
						modeUnconfirmed:
							replay.ok && replay.snapshot.session?.modeUnconfirmed,
						queuePaused:
							!!held?.offer.pending.length ||
							(replay.ok && replay.snapshot.session?.queuePaused === true),
						checkIdentity: () =>
							assertIdentity({ ...session, epoch: opened.epoch }),
					},
				);
				if (held) {
					continued.adoptQueued(held.queued, { paused: true });
					const unjournaled = held.offer.pending.filter(
						(entry) => !entry.itemId,
					);
					if (unjournaled.length) continued.promptOnceStarted([], unjournaled);
				}
			} catch (error) {
				takeovers.block(attempt, "start_failed");
				throw error;
			}
			confirmLeaseOnStart(input.sessionId, attempt);
			promptHeldForRelaunch(input.sessionId);
			return { sessionId: input.sessionId, epoch: opened.epoch };
		},

		prompt(input, retryOfOperationId) {
			const parsed: PromptInput = promptInputSchema.parse(input);
			const dedupeKey = `prompt:${parsed.commandId}`;
			if (retryOfOperationId) {
				const prior = operations.getById(retryOfOperationId);
				if (
					!prior ||
					prior.sessionId !== parsed.sessionId ||
					prior.kind !== "prompt" ||
					(prior.state !== "uncertain" &&
						operations.getByDedupeKey(dedupeKey)?.retryOfOperationId !==
							retryOfOperationId)
				) {
					throw new OperationConflictError(dedupeKey);
				}
			}
			const { operation, created } = operations.record({
				dedupeKey,
				retryOfOperationId,
				kind: "prompt",
				sessionId: parsed.sessionId,
				scopeId: options.sessions.get(parsed.sessionId)?.scopeId ?? null,
				clientId: parsed.clientId,
				payload: {
					retryOfOperationId,
					sessionId: parsed.sessionId,
					clientId: parsed.clientId,
					content: parsed.content,
					steer: parsed.steer ?? null,
					softSteer: parsed.softSteer ?? null,
					snapshotWorktree: parsed.snapshotWorktree === true,
				},
			});
			if (!created) {
				const stored = operations.result<PromptResult>(operation);
				if (stored) return stored;
				reconcileOperations();
				const reconciled = operations.getById(operation.operationId);
				if (reconciled?.itemId) {
					return {
						itemId: reconciled.itemId,
						queued: reconciled.state === "pending",
					};
				}
			}
			// Delivery evidence is committed before the prompt can reach the agent.
			operations.mark(operation.operationId, "dispatched");
			let result: PromptResult;
			try {
				result = options.live
					.require(parsed.sessionId)
					.prompt(parsed.content, parsed.clientId, {
						operationId: operation.operationId,
						steerTurnId:
							parsed.steer?.expectedTurnId ?? parsed.softSteer?.expectedTurnId,
						softSteer: parsed.steer === undefined,
						snapshotWorktree: parsed.snapshotWorktree === true,
					});
			} catch (error) {
				if (!operations.getById(operation.operationId)?.itemId)
					operations.remove(operation.operationId);
				else
					operations.mark(
						operation.operationId,
						"uncertain",
						"delivery_unknown",
					);
				throw error;
			}
			operations.complete(operation.operationId, {
				result,
				state: result.queued ? "pending" : "dispatched",
				itemId: result.itemId,
			});
			return result;
		},

		removeQueuedPrompt(input) {
			const parsed: QueuedPromptInput = queuedPromptInputSchema.parse(input);
			runControl("removeQueuedPrompt", parsed, () => {
				options.live.require(parsed.sessionId).removeQueued(parsed.itemId);
			});
		},

		steerQueuedPrompt(input) {
			const parsed: QueuedPromptInput = queuedPromptInputSchema.parse(input);
			runControl("steerQueuedPrompt", parsed, () => {
				options.live.require(parsed.sessionId).steerQueued(parsed.itemId);
			});
		},

		updateQueuedPrompt(input) {
			const parsed: UpdateQueuedPromptInput =
				updateQueuedPromptInputSchema.parse(input);
			runControl("updateQueuedPrompt", parsed, () => {
				options.live
					.require(parsed.sessionId)
					.updateQueued(parsed.itemId, parsed.content);
			});
		},

		resumeQueue(input) {
			const parsed: ResumeQueueInput = resumeQueueInputSchema.parse(input);
			runControl("resumeQueue", parsed, () => {
				options.live.require(parsed.sessionId).resumeQueue();
			});
		},

		respondToUsageLimit(input) {
			const parsed: RespondToUsageLimitInput =
				respondToUsageLimitInputSchema.parse(input);
			runControl("respondToUsageLimit", parsed, () => {
				options.live
					.require(parsed.sessionId)
					.respondToUsageLimit(parsed.action);
			});
		},

		stopBackgroundTask(input) {
			const parsed: StopBackgroundTaskInput =
				stopBackgroundTaskInputSchema.parse(input);
			return runControl("stopBackgroundTask", parsed, () =>
				options.live
					.require(parsed.sessionId)
					.stopBackgroundTask(parsed.taskId),
			);
		},

		steerSubagent(input) {
			const parsed: SteerSubagentInput = steerSubagentInputSchema.parse(input);
			return runControl("steerSubagent", parsed, () =>
				options.live
					.require(parsed.sessionId)
					.steerSubagent(parsed.taskId, parsed.content),
			);
		},

		backgroundSubagent(input) {
			const parsed: BackgroundSubagentInput =
				backgroundSubagentInputSchema.parse(input);
			return runControl("backgroundSubagent", parsed, () =>
				options.live
					.require(parsed.sessionId)
					.backgroundSubagent(parsed.taskId),
			);
		},

		cancelTurn(input) {
			const parsed: CancelTurnInput = cancelTurnInputSchema.parse(input);
			runControl("cancelTurn", parsed, () => {
				options.live
					.require(parsed.sessionId)
					.cancelTurn(parsed.turnId, parsed.pauseQueue);
			});
		},

		respondToApproval(input) {
			const parsed: RespondToApprovalInput =
				respondToApprovalInputSchema.parse(input);
			runControl("respondToApproval", parsed, () => {
				options.live
					.require(parsed.sessionId)
					.respondToApproval(parsed.approvalId, parsed.decision);
			});
		},

		async setMode(input) {
			const parsed: SetModeInput = setModeInputSchema.parse(input);
			const accepted = await runControl("setMode", parsed, async () => {
				const live = options.live.require(parsed.sessionId);
				const order = pickOrder();
				const taken = await live.setMode(parsed.modeId);
				if (taken) rememberTaken(live, "mode", parsed.modeId, order);
				return taken;
			});
			if (accepted === false)
				throw new Error("the agent did not take that mode");
		},

		setConfigOption(input) {
			const parsed: SetConfigOptionInput =
				setConfigOptionInputSchema.parse(input);
			const taken = runControl("setConfigOption", parsed, () => {
				const live = options.live.require(parsed.sessionId);
				const option = live.state.configOptions?.find(
					(entry) => entry.id === parsed.configId,
				);
				const category = option ? selectionCategoryOf(option) : undefined;
				const order = pickOrder();
				return live
					.setConfigOption(parsed.configId, parsed.value)
					.then((accepted) => {
						if (accepted && category)
							rememberTaken(live, category, parsed.value, order);
						return accepted;
					});
			});
			if (!parsed.confirm) {
				void taken?.catch(() => undefined);
				return;
			}
			return Promise.resolve(taken).then((accepted) => {
				if (accepted === false)
					throw new Error("the agent did not take that setting");
			});
		},

		/**
		 * Branching is two steps: the agent copies its own session, and a new
		 * chat is opened onto the copy. Null when the harness cannot fork — the
		 * caller shows the conversation it already has rather than a dead one.
		 */
		async forkSession(input) {
			const parsed = forkSessionCommandSchema.parse(input);
			const dedupeKey = `forkSession:${parsed.commandId}`;
			const { operation } = operations.record({
				dedupeKey,
				kind: "forkSession",
				sessionId: parsed.sessionId,
				payload: {
					cwd: parsed.cwd,
					sessionId: parsed.sessionId,
					harness: parsed.harness ?? null,
					terminalId: parsed.terminalId ?? null,
					fromItemId: parsed.fromItemId ?? null,
				},
			});
			if (operation.resultJson)
				return operations.result<CreateSessionResult>(operation);
			return runOnce(dedupeKey, async () => {
				if (operation.state !== "pending")
					throw new OperationConflictError(dedupeKey, "uncertain");
				const live = options.live.require(parsed.sessionId);
				operations.mark(operation.operationId, "dispatched");
				const forked = await live.fork().catch((error: unknown) => {
					operations.mark(
						operation.operationId,
						"uncertain",
						"delivery_unknown",
					);
					throw error;
				});
				if (!forked) {
					operations.complete(operation.operationId, {
						result: null,
						state: "settled",
					});
					return null;
				}
				const source = options.sessions.get(parsed.sessionId);
				if (!source) {
					operations.mark(
						operation.operationId,
						"uncertain",
						"session_missing",
					);
					return null;
				}
				const harness = parsed.harness ?? source.harness;
				const created = this.createSession({
					commandId: deterministicCommandId(dedupeKey),
					scopeId: source.scopeId,
					cwd: parsed.cwd,
					harness,
					...(harness === source.harness ? sessionSelections(live.state) : {}),
					...(harness === source.harness && source.agentConfigId
						? { agentConfigId: source.agentConfigId }
						: {}),
					resume: { harnessSessionId: forked },
					...(parsed.terminalId ? { terminalId: parsed.terminalId } : {}),
				});
				operations.bindSession(operation.operationId, created.sessionId);
				operations.complete(operation.operationId, {
					result: created,
					state: "settled",
				});
				return created;
			});
		},

		/**
		 * A rewind continues in a new session with the transcript before the
		 * chosen message copied in, so the chat reads the same. An agent that can
		 * fork at a message resumes its own history cut there; any other is told
		 * that conversation in a hidden part of the edited prompt.
		 */
		async rewindSession(input) {
			const parsed = rewindSessionCommandSchema.parse(input);
			const dedupeKey = `rewindSession:${parsed.commandId}`;
			const { operation } = operations.record({
				dedupeKey,
				kind: "rewindSession",
				sessionId: parsed.sessionId,
				payload: { digest: payloadDigest(parsed) },
			});
			const stored = operations.result<CreateSessionResult>(operation);
			if (stored) return stored;
			const execute = async (): Promise<CreateSessionResult> => {
				const source = options.sessions.get(parsed.sessionId);
				const replay = replaySession(parsed.sessionId);
				if (!source || !replay.ok) {
					throw new Error(sessionNotRunningMessage(parsed.sessionId));
				}
				const before = transcriptBefore(
					replay.snapshot,
					parsed.itemId,
					source.harness,
				);
				if (!before) {
					throw new Error(
						`message ${parsed.itemId} is not in chat session ${parsed.sessionId}`,
					);
				}
				const sourceLive = options.live.get(parsed.sessionId);
				// Some agents fork a whole turn, so a cut inside one would keep what came after it.
				const cutAt = before.midTurn ? null : lastAgentMessageId(before.events);
				const forked =
					cutAt && sourceLive
						? await sourceLive
								.fork({ upToMessageId: cutAt })
								.catch((error: unknown) => {
									console.warn(
										"[chat-runtime] could not fork the agent at the rewind point",
										error,
									);
									return null;
								})
						: null;
				const created = this.createSession({
					commandId: deterministicCommandId(dedupeKey),
					scopeId: source.scopeId,
					cwd: parsed.cwd,
					harness: source.harness,
					...(source.agentConfigId
						? { agentConfigId: source.agentConfigId }
						: {}),
					...sessionSelections(sourceLive?.state ?? replay.snapshot.session),
					...explicitSelections(parsed),
					terminalId: sourceLive?.terminalId,
					...(forked
						? { resume: { harnessSessionId: forked, quiet: true } }
						: {}),
				});
				const seeded = replaySession(created.sessionId);
				const alreadyPrompted =
					seeded.ok &&
					[...seeded.snapshot.items.values()].some(
						({ item }) =>
							item.kind === "user_message" &&
							(item as UserMessage).clientId === `rewind-${parsed.commandId}`,
					);
				if (alreadyPrompted) return created;
				if (!running(created.sessionId)) {
					const row = options.sessions.get(created.sessionId);
					if (row?.harnessSessionId) {
						this.continueSession({
							sessionId: created.sessionId,
							cwd: parsed.cwd,
							harnessSessionId: row.harnessSessionId,
						});
					}
				}
				try {
					const live = options.live.require(created.sessionId);
					live.seed(before.events);
					live.prompt(
						[
							...(parsed.handoffPrompt && !forked
								? [
										{
											type: "text" as const,
											text: parsed.handoffPrompt,
											hidden: true,
										},
									]
								: []),
							{ type: "text", text: parsed.prompt },
						],
						`rewind-${parsed.commandId}`,
						{ snapshotWorktree: parsed.snapshotWorktree === true },
					);
				} catch (error) {
					await this.closeSession({ sessionId: created.sessionId }).catch(
						() => undefined,
					);
					throw error;
				}
				return created;
			};
			return runOnce(dedupeKey, async () => {
				if (operation.state !== "pending")
					throw new OperationConflictError(dedupeKey, "uncertain");
				operations.mark(operation.operationId, "dispatched");
				try {
					const created = await execute();
					operations.bindSession(operation.operationId, created.sessionId);
					operations.complete(operation.operationId, {
						result: created,
						state: "settled",
					});
					return created;
				} catch (error) {
					operations.mark(operation.operationId, "blocked", "rewind_failed");
					throw error;
				}
			});
		},

		async closeSession(input) {
			const parsed: CloseSessionInput = closeSessionInputSchema.parse(input);
			await closeChat(parsed.sessionId, {
				userClosed: parsed.userClosed === true,
			});
		},

		canRelaunchSession: (sessionId) => relaunchable(sessionId) !== null,

		async relaunchSession(sessionId) {
			const found = relaunchable(sessionId);
			if (!found) return false;
			const { live, cwd, harnessSessionId, limited } = found;
			const queued = live.unfinished()?.pausedPrompts ?? [];
			await options.live.dispose(sessionId);
			if (options.sessions.get(sessionId)?.closedAt) {
				options.journal.announce(sessionId);
				return false;
			}
			if (limited && queued.length > 0) heldForRelaunch.set(sessionId, queued);
			commands.continueSession({
				sessionId,
				cwd,
				harnessSessionId,
				agentConfigId: live.agentConfigId,
				terminalId: live.terminalId,
			});
			if (limited && queued.length === 0) {
				options.live
					.require(sessionId)
					.promptOnceStarted([[{ type: "text", text: CONTINUE_PROMPT }]]);
			}
			return true;
		},

		async closeScope(scopeId) {
			const closed = await options.live.disposeScope(scopeId);
			for (const sessionId of closed) {
				replays.delete(sessionId);
				heldForRelaunch.delete(sessionId);
				subagentItems.forget(sessionId);
				options.journal.announce(sessionId);
			}
		},

		async getTurnChanges({ cwd, ...input }) {
			const parsed = getTurnChangesInputSchema.parse(input);
			if (!options.checkpoints) return null;
			return options.checkpoints.changes({
				cwd,
				sessionId: parsed.sessionId,
				turnId: parsed.turnId,
				live: parsed.live === true,
				...turnAnchors(parsed.sessionId, parsed.anchorItemIds),
			});
		},

		undoTurnFiles({ cwd, ...input }) {
			const parsed = undoTurnFilesInputSchema.parse(input);
			return runControl("undoTurnFiles", parsed, () => {
				const checkpoints = options.checkpoints;
				if (!checkpoints) {
					return Promise.resolve<TurnUndoResult>({
						status: "refused",
						reason: "unsupported",
					});
				}
				if (options.live.busyIn(cwd)) {
					return Promise.resolve<TurnUndoResult>({
						status: "refused",
						reason: "busy",
					});
				}
				return checkpoints.undo({
					cwd,
					sessionId: parsed.sessionId,
					turnId: parsed.turnId,
					paths: parsed.paths,
					...turnAnchors(parsed.sessionId, parsed.anchorItemIds),
				});
			});
		},

		getSession(input) {
			const parsed: GetSessionInput = getSessionInputSchema.parse(input);
			const seq = options.sessions.get(parsed.sessionId)
				? options.journal.cursor(parsed.sessionId).seq
				: null;
			// Reading the cursor can backfill the row, so read the row after it.
			const session = options.sessions.get(parsed.sessionId);
			const lastError =
				session?.status === "dead" ? lastErrorNotice(parsed.sessionId) : null;
			let recovery: GetSessionResult["recovery"];
			if (session && !session.closedAt && !running(parsed.sessionId)) {
				reconcileOperations(parsed.sessionId);
				const offer = buildOffer(session)?.offer;
				if (
					offer?.uncertain.length ||
					offer?.blockedReason === "unbound_startup"
				) {
					recovery = "resend";
				} else if (offer?.pending.length || offer?.interrupted) {
					recovery = "resume";
				}
			}
			return {
				...(recovery ? { recovery } : {}),
				live: options.live.get(parsed.sessionId) !== null,
				session,
				cursor: session && seq !== null ? { epoch: session.epoch, seq } : null,
				...(lastError ? { lastError } : {}),
			};
		},

		getQueue(input) {
			const parsed: GetSessionInput = getSessionInputSchema.parse(input);
			const session = options.live.get(parsed.sessionId);
			if (!session) {
				return { live: false, paused: false, limited: false, prompts: [] };
			}
			return { live: true, ...session.queueState };
		},

		listSessions,

		async discoverSessions(input) {
			const parsed = discoverSessionsCommandSchema.parse(input);
			const [page, cwds] = await Promise.all([
				options.live.discoverSessions({
					harness: parsed.harness,
					scopeId: parsed.scopeId,
					cwd: parsed.cwd,
					...(parsed.agentConfigId
						? { agentConfigId: parsed.agentConfigId }
						: {}),
					...(parsed.cursor ? { cursor: parsed.cursor } : {}),
				}),
				equivalentPaths(parsed.cwd),
			]);
			return {
				...page,
				sessions: page.sessions.filter((session) =>
					cwds.has(pathKey(session.cwd)),
				),
			};
		},

		getItems(input) {
			const parsed: GetItemsInput = getItemsInputSchema.parse(input);
			const page = readPage(options.db, parsed.sessionId, {
				before: parsed.before,
				limit: parsed.limit,
			});
			if (!page.ok || parsed.nestedSubagents) return page;
			return {
				...page,
				envelopes: page.envelopes.filter(
					(envelope) => !subagentItems.hiddenFromFlatView(envelope),
				),
			};
		},

		getOutline(input) {
			const { sessionId, nestedSubagents } = getOutlineInputSchema.parse(input);
			const replayed = replaySession(sessionId);
			if (!replayed.ok) return replayed;
			const outline = outlineSnapshot(replayed.snapshot);
			if (nestedSubagents) return { ok: true, outline };
			return {
				ok: true,
				outline: {
					...outline,
					items: outline.items.filter(
						(stored) => !subagentItems.hides(sessionId, stored.item),
					),
				},
			};
		},

		getItemBodies(input) {
			const { sessionId, itemIds, nestedSubagents } =
				getItemBodiesInputSchema.parse(input);
			const replayed = replaySession(sessionId);
			if (!replayed.ok) return replayed;
			return {
				ok: true,
				items: itemIds.flatMap((id) => {
					const stored = replayed.snapshot.items.get(id);
					if (
						!stored ||
						(!nestedSubagents && subagentItems.hides(sessionId, stored.item))
					)
						return [];
					return [stored];
				}),
			};
		},

		listRecoveryOffers(input) {
			reconcileOperations();
			const rows = input?.scopeId
				? options.sessions.listByScope(input.scopeId)
				: options.sessions.list();
			return rows.flatMap((row) => {
				const built = buildOffer(row);
				return built ? [built.offer] : [];
			});
		},

		discardRecoveryOperation(input) {
			const operation = operations.getById(input.operationId);
			if (!operation) return null;
			if (operation.itemId && operation.sessionId) {
				const live = options.live.get(operation.sessionId);
				const itemId = operation.itemId;
				if (
					live?.queueState.prompts.some((prompt) => prompt.itemId === itemId)
				) {
					live.removeQueued(itemId);
				} else {
					const replay = replaySession(operation.sessionId);
					const stored = replay.ok
						? replay.snapshot.items.get(itemId)
						: undefined;
					const item = stored?.item as UserMessage | undefined;
					if (stored && item?.kind === "user_message" && item.queued) {
						const { queued: _queued, ...rest } = item;
						options.journal.appendEnvelope(operation.sessionId, {
							type: "item",
							item: { ...rest, discarded: true },
							turnId: stored.turnId,
						});
					}
				}
			}
			return operations.discard(input.operationId);
		},

		operationsForSession(sessionId) {
			return operations.listForSession(sessionId);
		},

		resumeRecoveredSession(input) {
			const session = options.sessions.get(input.sessionId);
			if (!session)
				throw new Error(`chat session ${input.sessionId} not found`);
			if (session.closedByUser)
				throw new Error(
					`chat session ${input.sessionId} was closed by the user`,
				);
			assertIdentity(session);
			if (options.identityRevision && !input.accountConfirmed) {
				throw new Error(
					`chat session ${session.sessionId} requires account confirmation`,
				);
			}
			reconcileOperations();
			const built = buildOffer(session);
			const live0 = options.live.get(input.sessionId);
			const alreadyLive = live0 !== null && live0.state.status !== "dead";
			const created = { sessionId: session.sessionId, epoch: session.epoch };
			if (!session.harnessSessionId) {
				if (
					!input.startFresh ||
					!input.accountConfirmed ||
					(built?.offer.uncertain.length && !input.resendConfirmed) ||
					built?.offer.blockedReason !== "unbound_startup"
				) {
					throw new Error(
						`chat session ${input.sessionId} has no native session to resume`,
					);
				}
				if (live0)
					void options.live
						.dispose(input.sessionId)
						.catch((error) =>
							console.warn(
								"[chat-runtime] could not dispose unbound session",
								error,
							),
						);
				const replay = replaySession(input.sessionId);
				if (!replay.ok) throw new Error("chat journal is unreadable");
				options.live.create(
					{
						sessionId: session.sessionId,
						scopeId: session.scopeId,
						harness: session.harness,
						agentConfigId: session.agentConfigId ?? undefined,
						cwd: input.cwd,
						terminalId: session.launchTerminalId ?? undefined,
						...sessionSelections(replay.snapshot.session),
					},
					{
						requireNativeId: true,
						modeUnconfirmed: replay.snapshot.session?.modeUnconfirmed,
						queuePaused: replay.snapshot.session?.queuePaused === true,
						checkIdentity: () => assertIdentity(session),
					},
				);
			} else if (!alreadyLive) {
				this.continueSession({
					sessionId: input.sessionId,
					restoreQueue: true,
					cwd: input.cwd,
					harnessSessionId: session.harnessSessionId,
					...(session.agentConfigId
						? { agentConfigId: session.agentConfigId }
						: {}),
				});
			}
			if (!built) return created;
			const live = options.live.require(input.sessionId);
			const ready: RecoveryPromptOffer[] = [];
			const paused: RecoveryPromptOffer[] = [];
			const dispatchedIds: string[] = [];
			if (input.sendContinue && built.offer.interrupted) {
				const replay = replaySession(input.sessionId);
				const interruptedId = replay.ok
					? deriveTimeline(replay.snapshot).at(-1)?.turn?.id
					: undefined;
				const clientId = `recovery-continue-${input.sessionId}-${session.epoch}-${interruptedId ?? "waiting"}`;
				const content: UserContent[] = [
					{ type: "text", text: CONTINUE_PROMPT },
				];
				const { operation, created: fresh } = operations.record({
					dedupeKey: `prompt:${deterministicCommandId(clientId)}`,
					kind: "prompt",
					sessionId: input.sessionId,
					scopeId: session.scopeId,
					clientId,
					payload: { clientId, content, paused: false },
				});
				if (fresh || operation.state === "pending") {
					ready.push({
						content,
						clientId,
						operationId: operation.operationId,
						paused: false,
					});
					dispatchedIds.push(operation.operationId);
				}
			}
			for (const entry of built.offer.pending) {
				if (entry.itemId) continue;
				(entry.paused ? paused : ready).push(entry);
				if (entry.operationId) dispatchedIds.push(entry.operationId);
			}
			if (ready.length > 0 || paused.length > 0) {
				for (const operationId of dispatchedIds) {
					operations.mark(operationId, "dispatched");
				}
				live.promptOnceStarted(ready, paused);
			}
			const queuedById = new Map(
				built.queued.map((entry) => [entry.item.id, entry]),
			);
			const adoptReady: QueuedEntry[] = [];
			const adoptPaused: QueuedEntry[] = [];
			for (const entry of built.offer.pending) {
				const queued = entry.itemId ? queuedById.get(entry.itemId) : undefined;
				if (!queued) continue;
				(entry.paused ? adoptPaused : adoptReady).push(queued);
				if (entry.operationId) {
					operations.mark(entry.operationId, "dispatched");
				}
			}
			if (adoptReady.length > 0) live.adoptQueued(adoptReady);
			if (adoptPaused.length > 0)
				live.adoptQueued(adoptPaused, { paused: true });
			return created;
		},
	};
	return commands;
}

async function equivalentPaths(path: string): Promise<Set<string>> {
	const paths = new Set([pathKey(path)]);
	const real = await realpath(path).catch(() => null);
	if (real) paths.add(pathKey(real));
	return paths;
}

export function pathKey(
	path: string,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform !== "win32") return resolve(path);
	return win32.resolve(path).toLowerCase();
}
