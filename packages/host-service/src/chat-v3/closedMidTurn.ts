import { CONTINUE_PROMPT } from "@superset/chat/core";
import type {
	ChatRuntime,
	LiveSession,
	RecoveryOffer,
} from "@superset/chat-runtime";
import { deterministicCommandId } from "@superset/chat-runtime";
import {
	type ClosedChat,
	closedChatKey,
	dedupeClosedChats,
	extraPrompts,
	isOperationConflict,
	journalOwnsQueue,
	knownPromptContents,
	recoveryOffersBySession,
	sendExtraPrompts,
	uncertainPromptOperations,
} from "./resumeAfterUpdate";

const CONTINUE = [{ type: "text" as const, text: CONTINUE_PROMPT }];

export type ClosedChatBlockedReason =
	| "missing-provider"
	| "account"
	| "ambiguous"
	| "unverified-terminal";

export type ClosedMidTurnChat = {
	sessionId: string;
	workspaceId: string;
	title: string | null;
	/** Set only in `blocked()` results: why this chat cannot be resumed yet. */
	blocked?: ClosedChatBlockedReason;
};

export type BlockedClosedChat = ClosedMidTurnChat & {
	blocked: ClosedChatBlockedReason;
	harness: string;
	/** Prompts waiting to run, not counting a paused queue. */
	queuedCount: number;
	/** Prompts held in a paused queue. */
	pausedCount: number;
	/** Prompts whose delivery the runtime cannot confirm. */
	uncertainCount?: number;
	requiresFreshStart?: true;
	/** A turn or background task was still running when Paradev closed. */
	interrupted: boolean;
};

type PausedState =
	| {
			kind: "own";
			sessionId: string;
			title: string | null;
			terminalId: string | undefined;
	  }
	| { kind: "replaced"; sessionId: string; title: string | null }
	| {
			kind: "runtime";
			sessionId: string;
			title: string | null;
			offer: RecoveryOffer;
	  }
	| { kind: "blocked"; reason: ClosedChatBlockedReason; title: string | null }
	| { kind: "claimed" }
	| { kind: "continued" };

type SessionRow = ReturnType<ChatRuntime["sessions"]["get"]>;

function sameConfig(row: SessionRow, live: LiveSession): boolean {
	return (row?.agentConfigId ?? undefined) === live.agentConfigId;
}

export function createClosedMidTurn(options: {
	runtime: () => ChatRuntime;
	resolveCwd: (scopeId: string) => string;
	/** The set of chats waiting for an answer changed. */
	onChange?: () => void;
	/** Store the pending set now; called before a takeover is dispatched. */
	persist?: () => void;
	/** False for a chat whose agent config can no longer carry it on its account. */
	keepsAccount?: (chat: ClosedChat) => boolean;
	/** The account check for an explicit per-chat retry; defaults to `keepsAccount`. */
	keepsAccountForRetry?: (chat: ClosedChat) => boolean;
	now?: () => number;
}) {
	const chats = new Map<string, ClosedChat>();
	const discarded = new Set<string>();
	const watching = new Set<string>();
	let resuming: Promise<number> | null = null;

	const changed = () => options.onChange?.();
	const persistNow = () => {
		try {
			options.persist?.();
		} catch (error) {
			console.warn("[chat-v3] could not record the chats to resume", error);
		}
		changed();
	};
	const forget = (sessionId: string) => {
		if (chats.delete(sessionId)) persistNow();
	};
	const accountCheck = (
		check: ((chat: ClosedChat) => boolean) | undefined,
		chat: ClosedChat,
	): boolean => {
		if (!check) return true;
		try {
			return check(chat);
		} catch {
			return false;
		}
	};
	const keepsAccount = (chat: ClosedChat): boolean =>
		accountCheck(options.keepsAccount, chat);
	const keepsAccountForRetry = (chat: ClosedChat): boolean =>
		accountCheck(options.keepsAccountForRetry ?? options.keepsAccount, chat);

	const offerFor = (chat: ClosedChat): RecoveryOffer | null =>
		recoveryOffersBySession(options.runtime(), chat.scopeId).get(
			chat.sessionId,
		) ?? null;

	const synthFromOffer = (offer: RecoveryOffer): ClosedChat => ({
		sessionId: offer.sessionId,
		scopeId: offer.scopeId,
		harness: offer.harness,
		harnessSessionId: offer.harnessSessionId ?? "",
		...(offer.blockedReason === "unbound_startup"
			? { unboundStartup: true as const }
			: {}),
		journalEpoch: offer.epoch,
		interrupted: offer.interrupted,
		prompts: offer.pending
			.filter((entry) => !entry.paused)
			.map((entry) => entry.content),
		pausedPrompts: offer.pending
			.filter((entry) => entry.paused)
			.map((entry) => entry.content),
	});

	const replace = (chat: ClosedChat) => {
		chats.set(chat.sessionId, chat);
	};

	/**
	 * Where a paused chat lives now, and whether resuming it is safe. A chat
	 * is only ever forgotten on positive evidence that someone continued it:
	 * a missing provider, a changed account, or an unverified terminal keeps
	 * the record and blocks the resume instead.
	 */
	const pausedIn = (
		chat: ClosedChat,
		offer?: RecoveryOffer | null,
		forRetry = false,
	): PausedState => {
		const runtime = options.runtime();
		const accountOk = forRetry ? keepsAccountForRetry : keepsAccount;
		if (chat.claim?.state === "ambiguous") {
			return {
				kind: "blocked",
				reason: "ambiguous",
				title: runtime.sessions.get(chat.sessionId)?.title ?? null,
			};
		}
		if (chat.claim) return { kind: "claimed" };
		const claimedBySibling = [...chats.values()].some(
			(other) =>
				other.sessionId !== chat.sessionId &&
				!!chat.harnessSessionId &&
				other.claim !== undefined &&
				closedChatKey(other) === closedChatKey(chat),
		);
		if (claimedBySibling) return { kind: "claimed" };
		const row = runtime.sessions.get(chat.sessionId);
		if (offer !== undefined && offer !== null) {
			const title = offer.title ?? row?.title ?? null;
			if (!offer.supported || offer.blockedReason === "provider_unavailable") {
				return { kind: "blocked", reason: "missing-provider", title };
			}
			const fresh = forRetry && offer.blockedReason === "unbound_startup";
			if (
				offer.uncertain.length > 0 ||
				(!fresh &&
					(offer.harnessSessionId === null ||
						(offer.blockedReason !== undefined &&
							!(forRetry && offer.blockedReason === "start_failed"))))
			) {
				return { kind: "blocked", reason: "ambiguous", title };
			}
			if (!accountOk(chat)) {
				return { kind: "blocked", reason: "account", title };
			}
			return { kind: "runtime", sessionId: chat.sessionId, title, offer };
		}
		if (uncertainPromptOperations(runtime, chat.sessionId).length > 0) {
			return {
				kind: "blocked",
				reason: "ambiguous",
				title: row?.title ?? null,
			};
		}
		if (!runtime.live.supports(chat.harness)) {
			return {
				kind: "blocked",
				reason: "missing-provider",
				title: row?.title ?? null,
			};
		}
		if (journalOwnsQueue(runtime, chat)) return { kind: "continued" };
		if (!accountOk(chat)) {
			return { kind: "blocked", reason: "account", title: row?.title ?? null };
		}
		if (row && !row.closedAt) {
			return {
				kind: "own",
				sessionId: chat.sessionId,
				title: row.title,
				terminalId: chat.terminalId,
			};
		}
		if (!chat.terminalId) return { kind: "continued" };
		const live = runtime.live.forTerminal(chat.terminalId);
		if (!live) return { kind: "continued" };
		const replacement = runtime.sessions.get(live.sessionId);
		const verified =
			replacement !== null &&
			!replacement.closedAt &&
			replacement.scopeId === chat.scopeId &&
			replacement.harness === chat.harness &&
			replacement.harnessSessionId === chat.harnessSessionId &&
			(replacement.agentConfigId ?? undefined) ===
				(row?.agentConfigId ?? undefined) &&
			live.scopeId === chat.scopeId &&
			live.harness === chat.harness &&
			sameConfig(row, live);
		if (!verified) {
			const looksLikeOurs =
				replacement !== null &&
				replacement.harnessSessionId == null &&
				replacement.scopeId === chat.scopeId &&
				replacement.harness === chat.harness &&
				live.sessionId !== chat.sessionId;
			if (looksLikeOurs) {
				return {
					kind: "blocked",
					reason: "unverified-terminal",
					title: row?.title ?? replacement.title ?? null,
				};
			}
			return {
				kind: "own",
				sessionId: chat.sessionId,
				title: row?.title ?? null,
				terminalId: undefined,
			};
		}
		if (live.promptsSent > 0) return { kind: "continued" };
		return {
			kind: "replaced",
			sessionId: live.sessionId,
			title: replacement.title,
		};
	};

	const retire = (chat: ClosedChat, successorSessionId: string): boolean => {
		const current = chats.get(chat.sessionId);
		if (current?.claim?.successorSessionId !== successorSessionId) return false;
		chats.delete(chat.sessionId);
		persistNow();
		if (
			successorSessionId !== chat.sessionId &&
			current.claim?.via === "resume"
		) {
			void options
				.runtime()
				.commands.closeSession({ sessionId: chat.sessionId })
				.catch((error: unknown) => {
					console.warn(
						"[chat-v3] could not close the chat a resume replaced",
						error,
					);
				});
		}
		return true;
	};

	const markAmbiguous = (chat: ClosedChat): void => {
		const current = chats.get(chat.sessionId);
		if (!current?.claim || current.claim.state === "ambiguous") return;
		replace({
			...current,
			claim: { ...current.claim, state: "ambiguous" },
		});
		persistNow();
	};

	const watchClaim = (chat: ClosedChat): void => {
		const successorId = chat.claim?.successorSessionId;
		if (!successorId || chat.claim?.state !== "pending") return;
		const key = `${chat.sessionId}\0${successorId}`;
		if (watching.has(key)) return;
		const live = options.runtime().live.get?.(successorId);
		const whenStarted = (
			live as { whenStarted?: () => Promise<boolean> } | null | undefined
		)?.whenStarted;
		if (!live || typeof whenStarted !== "function") return;
		watching.add(key);
		void whenStarted
			.call(live)
			.then((started) => {
				if (started) reconcileOne(chat.sessionId);
				else markAmbiguous(chat);
			})
			.catch(() => markAmbiguous(chat))
			.finally(() => watching.delete(key));
	};

	const reconcileOne = (sessionId: string): boolean => {
		const chat = chats.get(sessionId);
		if (!chat?.claim || chat.claim.state !== "pending") return false;
		const runtime = options.runtime();
		const successorId = chat.claim.successorSessionId;
		const successor = runtime.sessions.get(successorId);
		if (successor?.closedByUser && successor.closedAt) {
			chats.delete(sessionId);
			persistNow();
			return true;
		}
		if (typeof runtime.live.get !== "function") return false;
		const live = runtime.live.get(successorId);
		if (!live) {
			if (successor?.status === "dead") markAmbiguous(chat);
			return false;
		}
		const status = live.state?.status;
		if (status === "dead") {
			markAmbiguous(chat);
			return false;
		}
		if (!status || status === "starting" || live.hasStarted === null) {
			watchClaim(chat);
			return false;
		}
		const rotated =
			!chat.unboundStartup &&
			successor?.harnessSessionId != null &&
			successor.harnessSessionId !== chat.harnessSessionId;
		if (
			rotated ||
			live.scopeId !== chat.scopeId ||
			live.harness !== chat.harness ||
			!sameConfig(runtime.sessions.get(chat.sessionId), live)
		) {
			markAmbiguous(chat);
			return false;
		}
		return retire(chat, successorId);
	};

	const claimFor = (
		chat: ClosedChat,
		successorSessionId: string,
		via: "resume" | "terminal" | "runtime",
	): ClosedChat => ({
		...chat,
		claim: {
			successorSessionId,
			via,
			claimedAt: (options.now ?? Date.now)(),
			state: "pending",
		},
	});

	const resumeOne = async (
		chat: ClosedChat,
		paused: Extract<PausedState, { kind: "own" | "replaced" | "runtime" }>,
		forRetry = false,
	): Promise<void> => {
		const runtime = options.runtime();
		if (!(forRetry ? keepsAccountForRetry(chat) : keepsAccount(chat))) {
			throw new Error("the chat's agent config no longer carries it");
		}
		if (paused.kind === "runtime") {
			if (
				uncertainPromptOperations(runtime, chat.sessionId).length > 0 ||
				paused.offer.uncertain.length > 0
			) {
				throw new Error("a prompt's delivery is still uncertain");
			}
			const extras = journalOwnsQueue(runtime, chat)
				? []
				: extraPrompts(
						chat,
						knownPromptContents(runtime, chat.sessionId, paused.offer),
					);
			persistNow();
			const created = runtime.commands.resumeRecoveredSession({
				sessionId: chat.sessionId,
				...(forRetry ? { accountConfirmed: true } : {}),
				...(paused.offer.blockedReason === "unbound_startup"
					? { startFresh: true }
					: {}),
				cwd: options.resolveCwd(chat.scopeId),
				sendContinue: chat.interrupted || paused.offer.interrupted,
			});
			sendExtraPrompts(runtime, chat.sessionId, extras);
			const claimed = claimFor(chat, created.sessionId, "runtime");
			replace(claimed);
			persistNow();
			watchClaim(claimed);
			reconcileOne(chat.sessionId);
			return;
		}
		if (uncertainPromptOperations(runtime, chat.sessionId).length > 0) {
			throw new Error("a prompt's delivery is still uncertain");
		}
		const continued = [
			...(chat.interrupted ? [CONTINUE] : []),
			...chat.prompts,
		];
		const onlyQueue = continued.length === 0;
		const prompts = onlyQueue ? chat.pausedPrompts : continued;
		const pausedPrompts = onlyQueue ? [] : chat.pausedPrompts;
		if (paused.kind === "replaced") {
			const live = runtime.live.require(paused.sessionId);
			if (live.state?.status === "dead") {
				throw new Error("the reopened chat's agent is not running");
			}
			const claimed = claimFor(chat, paused.sessionId, "terminal");
			replace(claimed);
			persistNow();
			try {
				live.promptOnceStarted(prompts, pausedPrompts, () => {
					retire(claimed, paused.sessionId);
				});
			} catch (error) {
				replace(chat);
				persistNow();
				throw error;
			}
			reconcileOne(chat.sessionId);
			return;
		}
		persistNow();
		const created = runtime.commands.resumeSession({
			...(forRetry ? { accountConfirmed: true } : {}),
			scopeId: chat.scopeId,
			harness: chat.harness,
			harnessSessionId: chat.harnessSessionId,
			terminalId: paused.terminalId,
			modeId: chat.modeId,
			modelId: chat.modelId,
			effortId: chat.effortId,
			fast: chat.fast,
			cwd: options.resolveCwd(chat.scopeId),
			prompts,
			pausedPrompts,
			replacesSessionId: chat.sessionId,
		});
		const claimed = claimFor(chat, created.sessionId, "resume");
		replace(claimed);
		persistNow();
		watchClaim(claimed);
		reconcileOne(chat.sessionId);
	};

	/** One resume attempt. True only when a takeover was dispatched. */
	const attempt = async (
		chat: ClosedChat,
		offer?: RecoveryOffer | null,
		forRetry = false,
	): Promise<boolean> => {
		const paused = pausedIn(chat, offer ?? offerFor(chat), forRetry);
		if (paused.kind === "continued") {
			forget(chat.sessionId);
			return false;
		}
		if (paused.kind === "claimed") {
			reconcileOne(chat.sessionId);
			return false;
		}
		if (paused.kind === "blocked") return false;
		try {
			await resumeOne(chat, paused, forRetry);
			return true;
		} catch (error) {
			console.warn("[chat-v3] could not resume a chat Paradev closed", error);
			if (isOperationConflict(error) && chats.has(chat.sessionId)) {
				replace({
					...chat,
					claim: {
						successorSessionId: chat.sessionId,
						via: "runtime",
						claimedAt: (options.now ?? Date.now)(),
						state: "ambiguous",
					},
				});
				persistNow();
			}
			return false;
		}
	};

	const resumeAll = async (): Promise<number> => {
		let resumed = 0;
		const offers = recoveryOffersBySession(options.runtime());
		const attempted = new Set<string>();
		for (const chat of [...chats.values()]) {
			attempted.add(chat.sessionId);
			if (await attempt(chat, offers.get(chat.sessionId) ?? null)) resumed++;
		}
		for (const offer of offers.values()) {
			if (attempted.has(offer.sessionId) || discarded.has(offer.sessionId)) {
				continue;
			}
			if (await attempt(synthFromOffer(offer), offer)) resumed++;
		}
		return resumed;
	};

	const clearAmbiguousClaim = (sessionId: string): boolean => {
		const chat = chats.get(sessionId);
		if (chat?.claim?.state !== "ambiguous") return false;
		const { claim: _claim, ...rest } = chat;
		replace(rest);
		persistNow();
		return true;
	};

	type ListedChat =
		| { blockedChat: BlockedClosedChat }
		| { openChat: ClosedMidTurnChat };

	const listAll = (): ListedChat[] => {
		const listed: ListedChat[] = [];
		const offers = recoveryOffersBySession(options.runtime());
		const seen = new Set<string>();
		const push = (chat: ClosedChat, offer: RecoveryOffer | null) => {
			const paused = pausedIn(chat, offer);
			if (paused.kind === "continued") {
				forget(chat.sessionId);
				return;
			}
			if (paused.kind === "claimed") {
				reconcileOne(chat.sessionId);
				return;
			}
			if (paused.kind === "blocked") {
				listed.push({
					blockedChat: {
						sessionId: chat.sessionId,
						workspaceId: chat.scopeId,
						title: paused.title,
						blocked: paused.reason,
						...(offer?.blockedReason === "unbound_startup"
							? { requiresFreshStart: true }
							: {}),
						harness: chat.harness,
						queuedCount: offer
							? offer.pending.filter((entry) => !entry.paused).length
							: chat.prompts.length,
						pausedCount: offer
							? offer.pending.filter((entry) => entry.paused).length
							: chat.pausedPrompts.length,
						uncertainCount:
							(offer?.uncertain.length ?? 0) +
							(offer
								? 0
								: uncertainPromptOperations(options.runtime(), chat.sessionId)
										.length),
						interrupted: offer?.interrupted ?? chat.interrupted,
					},
				});
				return;
			}
			listed.push({
				openChat: {
					sessionId: paused.sessionId,
					workspaceId: chat.scopeId,
					title: paused.title,
				},
			});
		};
		for (const chat of [...chats.values()]) {
			seen.add(chat.sessionId);
			push(chat, offers.get(chat.sessionId) ?? null);
		}
		for (const offer of offers.values()) {
			if (seen.has(offer.sessionId) || discarded.has(offer.sessionId)) {
				continue;
			}
			push(synthFromOffer(offer), offer);
		}
		return listed;
	};

	return {
		add(chat: ClosedChat): void {
			discarded.delete(chat.sessionId);
			let restored = chat;
			if (chat.claim?.state === "pending") {
				const live = options
					.runtime()
					.live.get?.(chat.claim.successorSessionId);
				const active =
					live !== null &&
					live !== undefined &&
					live.state?.status !== undefined &&
					live.state.status !== "dead";
				if (!active) {
					restored = {
						...chat,
						claim: { ...chat.claim, state: "ambiguous" },
					};
				}
			}
			const merged = dedupeClosedChats([...chats.values(), restored]);
			chats.clear();
			for (const entry of merged) chats.set(entry.sessionId, entry);
			changed();
		},

		/** Ingest runtime offers with no host record. Returns the chats added. */
		syncRuntimeOffers(): ClosedChat[] {
			const added: ClosedChat[] = [];
			for (const offer of recoveryOffersBySession(options.runtime()).values()) {
				if (chats.has(offer.sessionId) || discarded.has(offer.sessionId)) {
					continue;
				}
				const chat = synthFromOffer(offer);
				chats.set(chat.sessionId, chat);
				added.push(chat);
			}
			if (added.length > 0) changed();
			return added;
		},

		/** The chats still waiting, as last recorded, blocked and claimed included. */
		pending(): ClosedChat[] {
			return [...chats.values()];
		},

		/** Chats that can be resumed now. Blocked chats stay pending, unlisted. */
		list(): ClosedMidTurnChat[] {
			return listAll().flatMap((entry) =>
				"openChat" in entry ? [entry.openChat] : [],
			);
		},

		/** Chats kept but not resumable yet, with the reason and their queues. */
		blocked(): BlockedClosedChat[] {
			return listAll().flatMap((entry) =>
				"blockedChat" in entry ? [entry.blockedChat] : [],
			);
		},

		/**
		 * Retire claims whose successor has started, and mark the ones whose
		 * successor died as ambiguous. Returns how many records retired.
		 */
		reconcile(): number {
			let retired = 0;
			for (const chat of [...chats.values()]) {
				if (reconcileOne(chat.sessionId)) retired++;
			}
			return retired;
		},

		/** Calls that overlap share one pass, so no chat is resumed twice. */
		resume(): Promise<number> {
			resuming ??= resumeAll().finally(() => {
				resuming = null;
			});
			return resuming;
		},

		/** Explicitly release an ambiguous claim so the chat can be offered again. */
		clearAmbiguousClaim,

		/**
		 * Retry one blocked chat after an explicit user request. An ambiguous
		 * claim is released first, so its prompts may be sent a second time;
		 * callers must have the user's consent for that chat before calling.
		 * True only when a takeover was dispatched.
		 */
		async retryBlocked(
			sessionId: string,
			resendConfirmed = false,
		): Promise<boolean> {
			const runtime = options.runtime();
			const offer = recoveryOffersBySession(runtime).get(sessionId) ?? null;
			let chat = chats.get(sessionId);
			if (!chat && offer) {
				chat = synthFromOffer(offer);
				chats.set(sessionId, chat);
			}
			if (!chat) return false;
			if (
				!resendConfirmed &&
				(chat.claim?.state === "ambiguous" ||
					offer?.blockedReason === "unbound_startup")
			)
				return false;
			const uncertain = uncertainPromptOperations(runtime, sessionId);
			const uncertainEntries =
				offer !== null && offer.uncertain.length > 0
					? offer.uncertain.flatMap((entry) =>
							entry.operationId
								? [{ operationId: entry.operationId, content: entry.content }]
								: [],
						)
					: uncertain;
			if (uncertainEntries.length > 0) {
				if (
					!resendConfirmed ||
					!keepsAccountForRetry(chat) ||
					(offer !== null &&
						(!offer.supported ||
							(offer.harnessSessionId === null &&
								offer.blockedReason !== "unbound_startup"))) ||
					!runtime.live.supports(chat.harness)
				) {
					return false;
				}
				try {
					if (offer) {
						runtime.commands.resumeRecoveredSession({
							sessionId,
							accountConfirmed: true,
							resendConfirmed,
							...(offer.blockedReason === "unbound_startup"
								? { startFresh: true }
								: {}),
							cwd: options.resolveCwd(chat.scopeId),
							sendContinue: false,
						});
					} else if (!runtime.live.get?.(sessionId)) {
						return false;
					}
					for (const entry of uncertainEntries) {
						const seed = `host-retry:${entry.operationId}`;
						runtime.commands.prompt(
							{
								commandId: deterministicCommandId(seed),
								sessionId,
								clientId: seed,
								content: entry.content,
							},
							entry.operationId,
						);
					}
					for (const entry of uncertainEntries) {
						runtime.commands.discardRecoveryOperation?.({
							operationId: entry.operationId,
						});
					}
				} catch (error) {
					console.warn(
						"[chat-v3] could not retry a blocked chat's prompt",
						error,
					);
					if (isOperationConflict(error)) {
						replace({
							...chat,
							claim: {
								successorSessionId: sessionId,
								via: "runtime",
								claimedAt: (options.now ?? Date.now)(),
								state: "ambiguous",
							},
						});
						persistNow();
					}
					return false;
				}
				if (chat.claim?.state === "ambiguous") {
					clearAmbiguousClaim(sessionId);
				}
				const claimed = claimFor(
					chats.get(sessionId) ?? chat,
					sessionId,
					"runtime",
				);
				replace(claimed);
				persistNow();
				watchClaim(claimed);
				reconcileOne(sessionId);
				return true;
			}
			if (chat.claim?.state === "ambiguous") {
				clearAmbiguousClaim(sessionId);
			} else if (chat.claim) {
				reconcileOne(sessionId);
				return false;
			}
			const released = chats.get(sessionId);
			return released ? attempt(released, offer, true) : false;
		},

		/**
		 * Drop one chat's recovery records for good, in the host queue and in
		 * the runtime operation store. Its queued prompts will not be sent.
		 * Callers must confirm this chat with the user first.
		 */
		discard(sessionId: string): boolean {
			const runtime = options.runtime();
			const hadChat = chats.delete(sessionId);
			discarded.add(sessionId);
			let hadOffer = false;
			try {
				const operations =
					typeof runtime.commands.operationsForSession === "function"
						? runtime.commands.operationsForSession(sessionId)
						: [];
				for (const operation of operations) {
					if (
						["pending", "dispatched", "uncertain", "blocked"].includes(
							operation.state,
						)
					) {
						hadOffer = true;
						runtime.commands.discardRecoveryOperation?.({
							operationId: operation.operationId,
						});
					}
				}
				const remaining = recoveryOffersBySession(runtime).get(sessionId);
				if (remaining) {
					hadOffer = true;
					for (const entry of [...remaining.pending, ...remaining.uncertain]) {
						if (entry.operationId) {
							runtime.commands.discardRecoveryOperation?.({
								operationId: entry.operationId,
							});
						}
					}
					const stillThere = recoveryOffersBySession(runtime).get(sessionId);
					if (stillThere) {
						void runtime.commands
							.closeSession({ sessionId })
							.catch((error: unknown) => {
								console.warn(
									"[chat-v3] could not close a discarded chat",
									error,
								);
							});
					}
				}
			} catch (error) {
				console.warn("[chat-v3] could not discard recovery work", error);
			}
			if (hadChat || hadOffer) persistNow();
			return hadChat || hadOffer;
		},

		/**
		 * The user is not resuming now. The records stay, queues included,
		 * so the chats can be offered again on a later launch.
		 */
		keepPaused(): void {
			persistNow();
		},
	};
}
