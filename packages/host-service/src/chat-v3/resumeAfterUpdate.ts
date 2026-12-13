import {
	existsSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import {
	CONTINUE_AFTER_UPDATE_PROMPT,
	withoutWaitingContinues,
} from "@superset/chat/core";
import {
	isHiddenText,
	type UserContent,
	userContentSchema,
} from "@superset/chat/protocol";
import {
	type ChatRuntime,
	deterministicCommandId,
	type RecoveryOffer,
} from "@superset/chat-runtime";
import { z } from "zod";

export const RESUME_MARKER_MAX_AGE_MS = 30 * 60_000;

const sessionSchema = z.object({
	scopeId: z.string().min(1),
	harness: z.string().min(1),
	harnessSessionId: z.string().min(1),
	terminalId: z.string().min(1).optional(),
	modeId: z.string().optional(),
	modelId: z.string().optional(),
	effortId: z.string().optional(),
	fast: z.string().optional(),
	interrupted: z.boolean(),
	prompts: z.array(z.array(userContentSchema).min(1)),
	pausedPrompts: z.array(z.array(userContentSchema).min(1)).default([]),
});

const markerSchema = z.object({
	requestedAt: z.number(),
	sessions: z.array(z.unknown()).optional(),
});

/**
 * A takeover that was dispatched but is not yet confirmed started. The old
 * record stays until the successor proves it is running; `ambiguous` means
 * delivery can no longer be proved either way, so no automatic retry follows.
 */
const claimSchema = z.object({
	successorSessionId: z.string().min(1),
	via: z.enum(["resume", "terminal", "runtime"]),
	claimedAt: z.number(),
	state: z.enum(["pending", "ambiguous"]),
});

export type ClosedChatClaim = z.infer<typeof claimSchema>;

const closedChatSchema = sessionSchema
	.pick({
		scopeId: true,
		harness: true,
		harnessSessionId: true,
		terminalId: true,
		modeId: true,
		modelId: true,
		effortId: true,
		fast: true,
		pausedPrompts: true,
	})
	.extend({
		sessionId: z.string().min(1),
		harnessSessionId: z.string(),
		unboundStartup: z.literal(true).optional(),
		interrupted: z.boolean().default(true),
		prompts: z.array(z.array(userContentSchema).min(1)).default([]),
		claim: claimSchema.optional(),
		identityRevision: z.string().min(1).optional(),
		journalEpoch: z.string().optional(),
	})
	.refine((row) =>
		row.unboundStartup
			? row.harnessSessionId === ""
			: row.harnessSessionId.length > 0,
	)
	.transform(withoutWaitingContinues);

export type ClosedChat = z.infer<typeof closedChatSchema>;

/** One native conversation in one workspace, whichever local row recorded it. */
export function closedChatKey(
	chat: Pick<ClosedChat, "scopeId" | "harness" | "harnessSessionId">,
): string {
	return `${chat.scopeId}\0${chat.harness}\0${chat.harnessSessionId}`;
}

function unionPrompts(
	first: ClosedChat["prompts"],
	second: ClosedChat["prompts"],
): ClosedChat["prompts"] {
	const seen = new Set(first.map((content) => JSON.stringify(content)));
	const merged = [...first];
	for (const content of second) {
		const key = JSON.stringify(content);
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(content);
	}
	return merged;
}

function mergeClaim(
	kept: ClosedChatClaim | undefined,
	later: ClosedChatClaim | undefined,
): ClosedChatClaim | undefined {
	if (!kept) return later;
	if (!later) return kept;
	if (kept.state === "ambiguous" && later.state !== "ambiguous") return kept;
	return later.claimedAt >= kept.claimedAt ? later : kept;
}

/**
 * Copies of one local record collapse into one, and a record of the
 * successor a claim names folds into the claimed record. Distinct local
 * chats stay distinct even when they share a native conversation. A later
 * copy wins for defined settings, prompts keep their order without
 * duplicates, and an ambiguous claim is never merged away.
 */
export function dedupeClosedChats(chats: ClosedChat[]): ClosedChat[] {
	const bySession = new Map<string, ClosedChat>();
	const bySuccessor = new Map<string, string>();
	const store = (chat: ClosedChat) => {
		bySession.set(chat.sessionId, chat);
		if (chat.claim)
			bySuccessor.set(chat.claim.successorSessionId, chat.sessionId);
	};
	for (const chat of chats) {
		const keptId =
			(bySession.has(chat.sessionId) ? chat.sessionId : undefined) ??
			bySuccessor.get(chat.sessionId);
		const kept = keptId ? bySession.get(keptId) : undefined;
		if (!kept) {
			store(chat);
			continue;
		}
		store({
			...kept,
			terminalId: chat.terminalId ?? kept.terminalId,
			modeId: chat.modeId ?? kept.modeId,
			modelId: chat.modelId ?? kept.modelId,
			effortId: chat.effortId ?? kept.effortId,
			fast: chat.fast ?? kept.fast,
			interrupted: kept.interrupted || chat.interrupted,
			prompts: unionPrompts(kept.prompts, chat.prompts),
			pausedPrompts: unionPrompts(kept.pausedPrompts, chat.pausedPrompts),
			claim: mergeClaim(kept.claim, chat.claim),
			identityRevision: kept.identityRevision ?? chat.identityRevision,
			journalEpoch: kept.journalEpoch ?? chat.journalEpoch,
		});
	}
	return [...bySession.values()];
}

/** Durable runtime offers by local session id; empty on a runtime without them. */
export function recoveryOffersBySession(
	runtime: ChatRuntime,
	scopeId?: string,
): Map<string, RecoveryOffer> {
	const offers = new Map<string, RecoveryOffer>();
	try {
		if (typeof runtime.commands.listRecoveryOffers !== "function") {
			return offers;
		}
		for (const offer of runtime.commands.listRecoveryOffers(
			scopeId ? { scopeId } : undefined,
		)) {
			offers.set(offer.sessionId, offer);
		}
	} catch (error) {
		console.warn("[chat-v3] could not list recovery offers", error);
	}
	return offers;
}

export function isOperationConflict(error: unknown): boolean {
	const name = (error as { name?: string } | null)?.name ?? "";
	const message = error instanceof Error ? error.message : String(error);
	return (
		name === "OperationConflictError" ||
		message.includes("already used with a different payload")
	);
}

/** Prompt operations the runtime cannot prove were delivered, by session. */
export function uncertainPromptOperations(
	runtime: ChatRuntime,
	sessionId: string,
): { operationId: string; content: UserContent[] }[] {
	try {
		if (typeof runtime.commands.operationsForSession !== "function") return [];
		return runtime.commands
			.operationsForSession(sessionId)
			.filter(
				(operation) =>
					operation.kind === "prompt" && operation.state === "uncertain",
			)
			.flatMap((operation) => {
				try {
					const payload = JSON.parse(operation.payloadJson) as {
						content?: UserContent[];
					};
					return payload.content
						? [{ operationId: operation.operationId, content: payload.content }]
						: [];
				} catch {
					return [];
				}
			});
	} catch {
		return [];
	}
}

function shownContent(content: UserContent[]): UserContent[] {
	return content.filter(
		(part) =>
			part.type !== "text" || (!part.hidden && !isHiddenText(part.text)),
	);
}

function contentKey(content: UserContent[]): string {
	return JSON.stringify(shownContent(content));
}

export function journalOwnsQueue(
	runtime: ChatRuntime,
	chat: ClosedChat,
): boolean {
	if (chat.journalEpoch) return true;
	return (
		runtime.commands
			.operationsForSession?.(chat.sessionId)
			.some((op) => op.kind === "prompt") ?? false
	);
}

/** Every prompt content the runtime already owns for a session. */
export function knownPromptContents(
	runtime: ChatRuntime,
	sessionId: string,
	offer: RecoveryOffer | null,
): UserContent[][] {
	const known: UserContent[][] = [];
	if (offer) {
		for (const entry of [...offer.pending, ...offer.uncertain]) {
			known.push(entry.content);
		}
	}
	try {
		if (typeof runtime.commands.operationsForSession !== "function") {
			return known;
		}
		for (const operation of runtime.commands.operationsForSession(sessionId)) {
			if (operation.kind !== "prompt") continue;
			try {
				const payload = JSON.parse(operation.payloadJson) as {
					content?: UserContent[];
				};
				if (payload.content) known.push(payload.content);
			} catch {}
		}
	} catch {}
	return known;
}

/** Recorded prompts the runtime does not already own, in their saved order. */
export function extraPrompts(
	chat: Pick<ClosedChat, "prompts" | "pausedPrompts">,
	known: UserContent[][],
): UserContent[][] {
	const remaining = new Map<string, number>();
	for (const content of known) {
		const key = contentKey(content);
		remaining.set(key, (remaining.get(key) ?? 0) + 1);
	}
	const extras: UserContent[][] = [];
	for (const content of [...chat.prompts, ...chat.pausedPrompts]) {
		const key = contentKey(content);
		const count = remaining.get(key) ?? 0;
		if (count > 0) remaining.set(key, count - 1);
		else if (shownContent(content).length > 0 || content.length > 0) {
			extras.push(content);
		}
	}
	return extras;
}

/** Send prompts the runtime offer does not own, once per recorded content. */
export function sendExtraPrompts(
	runtime: ChatRuntime,
	sessionId: string,
	extras: UserContent[][],
): void {
	extras.forEach((content, index) => {
		const seed = `host-recovery:${sessionId}:${index}:${contentKey(content)}`;
		runtime.commands.prompt({
			commandId: deterministicCommandId(seed),
			sessionId,
			clientId: seed,
			content,
		});
	});
}

export function recordUnfinishedChats(
	runtime: ChatRuntime,
	markerPath: string,
	identityRevisionFor?: (sessionId: string) => string | null,
): boolean {
	if (!existsSync(markerPath)) return false;
	const marker = markerSchema.safeParse(readMarker(markerPath));
	const pending = `${markerPath}.${process.pid}.tmp`;
	writeFileSync(
		pending,
		JSON.stringify({
			requestedAt: marker.success ? marker.data.requestedAt : Date.now(),
			sessions: dedupeClosedChats(
				closedChatsOf(runtime).map((chat) => {
					const revision = identityRevisionFor?.(chat.sessionId);
					return revision ? { ...chat, identityRevision: revision } : chat;
				}),
			),
		}),
	);
	renameSync(pending, markerPath);
	return true;
}

function keepsAccountOf(
	keepsAccount: ((chat: ClosedChat) => boolean) | undefined,
	chat: ClosedChat,
): boolean {
	if (!keepsAccount) return true;
	try {
		return keepsAccount(chat);
	} catch {
		return false;
	}
}

/**
 * Resumes the chats an update restart stopped. Ones it cannot resume here
 * (the marker is too old, the provider is gone, the account no longer
 * carries the chat, or the resume failed) come back to be offered instead.
 * Dispatched chats come back as claims: their old records retire only once
 * the successor has started. When `persistPending` is given, every parsed
 * chat is durably stored before the marker is removed or anything resumes;
 * if that write fails, the marker stays and nothing is dispatched.
 */
export function resumeUnfinishedChats(options: {
	markerPath: string;
	runtime: () => ChatRuntime;
	resolveCwd: (scopeId: string) => string;
	/** False for a chat whose agent config can no longer carry it: it is offered, not continued on another account. */
	keepsAccount?: (chat: ClosedChat) => boolean;
	/** Durably store pending chats before the marker is consumed. */
	persistPending?: (chats: ClosedChat[]) => void;
	now?: number;
}): { resumed: number; offer: ClosedChat[]; claimed: ClosedChat[] } {
	const none = { resumed: 0, offer: [], claimed: [] };
	if (!existsSync(options.markerPath)) return none;
	const marker = markerSchema.safeParse(readMarker(options.markerPath));
	const sessions = marker.success
		? dedupeClosedChats(
				(marker.data.sessions ?? []).flatMap((entry) => {
					const parsed = closedChatSchema.safeParse(entry);
					return parsed.success ? [parsed.data] : [];
				}),
			)
		: [];
	if (sessions.length > 0 && options.persistPending) {
		try {
			options.persistPending(sessions);
		} catch (error) {
			console.warn("[chat-v3] could not record the chats to resume", error);
			return { resumed: 0, offer: sessions, claimed: [] };
		}
	}
	try {
		unlinkSync(options.markerPath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			console.warn("[chat-v3] could not remove the resume marker", error);
			return none;
		}
	}
	if (!marker.success || sessions.length === 0) return none;
	const now = options.now ?? Date.now();
	const age = now - marker.data.requestedAt;
	if (age > RESUME_MARKER_MAX_AGE_MS)
		return { resumed: 0, offer: sessions, claimed: [] };

	const runtime = options.runtime();
	const runtimeOffers = recoveryOffersBySession(runtime);
	const offer: ClosedChat[] = [];
	const claimed: ClosedChat[] = [];
	let resumed = 0;
	for (const chat of sessions) {
		const {
			sessionId: _sessionId,
			claim: _claim,
			identityRevision: _identityRevision,
			journalEpoch: _journalEpoch,
			unboundStartup: _unboundStartup,
			interrupted,
			prompts,
			...session
		} = chat;
		if (chat.claim) {
			claimed.push(
				chat.claim.state === "pending"
					? { ...chat, claim: { ...chat.claim, state: "ambiguous" } }
					: chat,
			);
			continue;
		}
		const runtimeOffer = runtimeOffers.get(chat.sessionId) ?? null;
		const uncertain = uncertainPromptOperations(runtime, chat.sessionId);
		if (
			chat.unboundStartup ||
			!runtime.live.supports(session.harness) ||
			(runtimeOffer !== null &&
				(!runtimeOffer.supported ||
					runtimeOffer.harnessSessionId === null ||
					runtimeOffer.blockedReason !== undefined ||
					runtimeOffer.uncertain.length > 0)) ||
			uncertain.length > 0 ||
			!keepsAccountOf(options.keepsAccount, chat)
		) {
			offer.push(chat);
			continue;
		}
		try {
			const owned = journalOwnsQueue(runtime, chat);
			if (owned && !runtimeOffer) continue;
			if (runtimeOffer) {
				const extras = owned
					? []
					: extraPrompts(
							chat,
							knownPromptContents(runtime, chat.sessionId, runtimeOffer),
						);
				const created = runtime.commands.resumeRecoveredSession({
					sessionId: chat.sessionId,
					cwd: options.resolveCwd(session.scopeId),
					sendContinue: interrupted || runtimeOffer.interrupted,
				});
				sendExtraPrompts(runtime, chat.sessionId, extras);
				resumed++;
				claimed.push({
					...chat,
					claim: {
						successorSessionId: created.sessionId,
						via: "runtime",
						claimedAt: now,
						state: "pending",
					},
				});
				continue;
			}
			const created = runtime.commands.resumeSession({
				...session,
				sourceSessionId: chat.sessionId,
				cwd: options.resolveCwd(session.scopeId),
				prompts: [
					...(interrupted
						? [[{ type: "text" as const, text: CONTINUE_AFTER_UPDATE_PROMPT }]]
						: []),
					...prompts,
				],
			});
			resumed++;
			claimed.push({
				...chat,
				claim: {
					successorSessionId: created.sessionId,
					via: "resume",
					claimedAt: now,
					state: "pending",
				},
			});
		} catch (error) {
			console.warn("[chat-v3] could not resume a chat after the update", error);
			offer.push(
				isOperationConflict(error)
					? {
							...chat,
							claim: {
								successorSessionId: chat.sessionId,
								via: "runtime" as const,
								claimedAt: now,
								state: "ambiguous" as const,
							},
						}
					: chat,
			);
		}
	}
	if (options.persistPending && (claimed.length > 0 || offer.length > 0)) {
		try {
			options.persistPending([...claimed, ...offer]);
		} catch (error) {
			console.warn("[chat-v3] could not record the chats to resume", error);
		}
	}
	return { resumed, offer, claimed };
}

/** Every chat with work left: a turn or background task running, or prompts queued. */
export function closedChatsOf(runtime: ChatRuntime): ClosedChat[] {
	return runtime.live.unfinished().map((session) => ({
		sessionId: session.sessionId,
		journalEpoch: runtime.sessions?.get(session.sessionId)?.epoch,
		scopeId: session.scopeId,
		harness: session.harness,
		harnessSessionId: session.harnessSessionId,
		terminalId: session.terminalId,
		modeId: session.modeId,
		modelId: session.modelId,
		effortId: session.effortId,
		fast: session.fast,
		interrupted: session.interrupted,
		prompts: session.prompts,
		pausedPrompts: session.pausedPrompts,
	}));
}

/** Writes the chats the next launch offers to resume, or removes the file when there are none. */
export function writeClosedChats(path: string, chats: ClosedChat[]): void {
	const deduped = dedupeClosedChats(chats);
	if (deduped.length === 0) {
		try {
			unlinkSync(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		return;
	}
	const pending = `${path}.${process.pid}.tmp`;
	writeFileSync(pending, JSON.stringify({ sessions: deduped }));
	renameSync(pending, path);
}

export function restoreClosedChats(path: string): ClosedChat[] {
	if (!existsSync(path)) return [];
	const parsed = z
		.object({ sessions: z.array(z.unknown()) })
		.safeParse(readMarker(path));
	if (!parsed.success) return [];
	return dedupeClosedChats(
		parsed.data.sessions.flatMap((entry) => {
			const chat = closedChatSchema.safeParse(entry);
			return chat.success ? [chat.data] : [];
		}),
	);
}

function readMarker(markerPath: string): unknown {
	try {
		return JSON.parse(readFileSync(markerPath, "utf8"));
	} catch {
		return null;
	}
}
