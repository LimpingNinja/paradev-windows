import type {
	DurableEvent,
	Envelope,
	SubagentStatus,
	ToolCall,
	Turn,
	UserContent,
} from "@superset/chat/protocol";
import { isDurableEnvelope } from "@superset/chat/protocol";
import { and, asc, desc, eq, gte, inArray, like } from "drizzle-orm";
import type { ChatDb, SubagentLinkRow } from "../../db";
import { chatJournal, chatSessionsLocal, chatSubagentLinks } from "../../db";
import type { ChatJournal } from "../../journal";
import { readSessionRow } from "../../projection";

export const SUBAGENT_TOOL_NAME = "paradev_subagent";
export const SUBAGENT_DELIVERY_CLIENT_PREFIX = "paradev-subagent-delivery:";

const RESULT_LIMIT = 2_000;

export function subagentDeliveryClientId(
	childSessionId: string,
	notifyKey: string,
): string {
	return `${SUBAGENT_DELIVERY_CLIENT_PREFIX}${childSessionId}:${notifyKey}`;
}

function deliveryKeyOfClientId(
	clientId: string | undefined,
	childSessionId: string,
): string | null {
	const prefix = `${SUBAGENT_DELIVERY_CLIENT_PREFIX}${childSessionId}:`;
	return clientId?.startsWith(prefix) ? clientId.slice(prefix.length) : null;
}

export type LinkSubagentInput = {
	childSessionId: string;
	parentSessionId: string;
	parentItemId: string;
	parentTurnId: string;
	scopeId: string;
	agent: string;
	title: string;
	prompt: string;
	depth: number;
	commandId?: string;
};

export type SubagentLinkView = {
	childSessionId: string;
	parentSessionId: string;
	parentItemId: string;
	title: string;
	agent: string;
	status: SubagentStatus;
};

export type SubagentParentDeliveryInput = {
	parentSessionId: string;
	scopeId: string;
	childSessionId: string;
	/** The parent agent config seen at link time, when one was known. */
	expectedAgentConfigId: string | null;
	content: UserContent[];
	clientId: string;
};

/**
 * `delivered` means the content reached the parent session input path, so it
 * is journaled there. `unavailable` and `wrong-account` must mean nothing was
 * handed over, unless `mayHaveJournaled` says the input path failed after it
 * wrote the message.
 */
export type SubagentParentDeliveryResult =
	| { status: "delivered"; queued: boolean }
	| { status: "unavailable"; mayHaveJournaled?: boolean }
	| { status: "wrong-account" };

export type SubagentTransferResult = {
	transferred: number;
	/** Set when identity proof failed, so no link moved. */
	rejected?: string;
};

export type SubagentLinksOptions = {
	journal: ChatJournal;
	publish: (envelope: Envelope) => void;
	now?: () => number;
	deliverToParent?: (
		input: SubagentParentDeliveryInput,
	) => SubagentParentDeliveryResult;
	parentAgentConfigId?: (parentSessionId: string) => string | null | undefined;
	/** Cancels a live child's turn and pauses its queue. False: no work. */
	cancelChild?: (input: {
		childSessionId: string;
		parentSessionId: string;
	}) => boolean;
	isSessionLive?: (sessionId: string) => boolean;
	/**
	 * Strong successor proof, such as a confirmed takeover lease. When this
	 * is set, adoption uses only it; row matching is not a fallback.
	 */
	verifiedPredecessor?: (successorSessionId: string) => string | null;
};

type TerminalStatus = Exclude<SubagentStatus, "running">;

type NotifiedCompletion = {
	key: string;
	status: TerminalStatus;
	result?: string;
	error?: string;
};

type RawOutput = {
	childTurnId?: unknown;
	result?: unknown;
	error?: unknown;
};

const TOOL_STATUS: Record<SubagentStatus, ToolCall["status"]> = {
	running: "running",
	idle: "completed",
	stopped: "canceled",
	failed: "failed",
};

function statusForTurn(turn: Turn): SubagentStatus {
	if (turn.status === "running") return "running";
	if (turn.status === "completed") return "idle";
	if (turn.status === "failed") return "failed";
	return "stopped";
}

function completionText(
	link: SubagentLinkRow,
	completion: NotifiedCompletion,
): string {
	const lines = [
		`Subagent "${link.title}" (${link.agent}) finished with status ${completion.status}.`,
		`Child session: ${link.childSessionId}`,
	];
	if (completion.error) lines.push(`Error: ${completion.error}`);
	if (completion.result) lines.push(`Result:\n${completion.result}`);
	return lines.join("\n");
}

export class SubagentLinks {
	private readonly now: () => number;
	private readonly known = new Set<string>();
	private readonly parents = new Set<string>();
	private readonly delivering = new Set<string>();
	private readonly unconfirmed = new Set<string>();

	constructor(
		private readonly db: ChatDb,
		private readonly options: SubagentLinksOptions,
	) {
		this.now = options.now ?? Date.now;
	}

	link(input: LinkSubagentInput): SubagentLinkRow {
		const now = this.now();
		const row: SubagentLinkRow = {
			childSessionId: input.childSessionId,
			parentSessionId: input.parentSessionId,
			parentItemId: input.parentItemId,
			parentTurnId: input.parentTurnId,
			scopeId: input.scopeId,
			agent: input.agent,
			title: input.title,
			status: "running",
			depth: input.depth,
			commandId: input.commandId ?? null,
			lastNotifiedTurnId: null,
			createdAt: now,
			updatedAt: now,
		};
		this.db.insert(chatSubagentLinks).values(row).run();
		this.known.add(row.childSessionId);
		this.parents.add(row.parentSessionId);
		this.appendParentItem(row, {
			id: row.parentItemId,
			kind: "tool_call",
			title: row.title,
			toolKind: "other",
			toolName: SUBAGENT_TOOL_NAME,
			status: "running",
			content: [{ type: "text", text: input.prompt }],
			subagent: true,
			subagentStatus: "running",
			canSteer: true,
			canStop: true,
			linkedSessionId: row.childSessionId,
			rawInput: {
				agent: row.agent,
				prompt: input.prompt,
				childSessionId: row.childSessionId,
				parentAgentConfigId: this.linkTimeAgentConfigId(row.parentSessionId),
			},
			startedAtMs: now,
		});
		this.reconcile(row.childSessionId);
		this.parentUserClosed(row.parentSessionId);
		return this.get(row.childSessionId) ?? row;
	}

	/**
	 * The user closed this parent on purpose. Its linked children stop
	 * working and keep their queued prompts paused and their transcripts
	 * readable. A close the user did not make, such as a takeover retiring
	 * the predecessor, changes nothing.
	 */
	parentUserClosed(parentSessionId: string): number {
		const parent = readSessionRow(this.db, parentSessionId);
		if (!parent?.closedByUser) return 0;
		const links = this.db
			.select()
			.from(chatSubagentLinks)
			.where(eq(chatSubagentLinks.parentSessionId, parentSessionId))
			.orderBy(asc(chatSubagentLinks.createdAt))
			.all();
		let cancelled = 0;
		for (const link of links) {
			try {
				this.reconcile(link.childSessionId);
				if (
					this.options.cancelChild?.({
						childSessionId: link.childSessionId,
						parentSessionId,
					})
				) {
					cancelled++;
				}
			} catch (error) {
				console.warn(
					`[chat-runtime] could not stop subagent ${link.childSessionId}`,
					error,
				);
			}
		}
		return cancelled;
	}

	get(childSessionId: string): SubagentLinkRow | null {
		return (
			this.db
				.select()
				.from(chatSubagentLinks)
				.where(eq(chatSubagentLinks.childSessionId, childSessionId))
				.get() ?? null
		);
	}

	byCommandId(commandId: string): SubagentLinkRow | null {
		return (
			this.db
				.select()
				.from(chatSubagentLinks)
				.where(eq(chatSubagentLinks.commandId, commandId))
				.get() ?? null
		);
	}

	/** 0 for a session nobody delegated to, else how deep the chain runs. */
	depthOf(sessionId: string): number {
		return this.get(sessionId)?.depth ?? 0;
	}

	listForParent(scopeId: string, parentSessionId: string): SubagentLinkView[] {
		const rows = this.db
			.select()
			.from(chatSubagentLinks)
			.where(
				and(
					eq(chatSubagentLinks.scopeId, scopeId),
					eq(chatSubagentLinks.parentSessionId, parentSessionId),
				),
			)
			.orderBy(asc(chatSubagentLinks.createdAt))
			.all();
		return rows.map((row) => {
			this.reconcile(row.childSessionId);
			const fresh = this.get(row.childSessionId) ?? row;
			return {
				childSessionId: fresh.childSessionId,
				parentSessionId: fresh.parentSessionId,
				parentItemId: fresh.parentItemId,
				title: fresh.title,
				agent: fresh.agent,
				status: fresh.status,
			};
		});
	}

	activeCount(parentSessionId: string): number {
		const rows = this.db
			.select({ childSessionId: chatSubagentLinks.childSessionId })
			.from(chatSubagentLinks)
			.where(eq(chatSubagentLinks.parentSessionId, parentSessionId))
			.all();
		let active = 0;
		for (const { childSessionId } of rows) {
			this.reconcile(childSessionId);
			if (this.get(childSessionId)?.status === "running") active++;
		}
		return active;
	}

	/**
	 * Removes one link so the child stands alone. The child keeps running
	 * and keeps its own children; the parent item loses its controls and
	 * completions stop reaching the parent. Null: no such link.
	 */
	detach(input: {
		scopeId: string;
		parentSessionId: string;
		childSessionId: string;
	}): SubagentLinkRow | null {
		const link = this.get(input.childSessionId);
		if (
			!link ||
			link.scopeId !== input.scopeId ||
			link.parentSessionId !== input.parentSessionId
		)
			return null;
		const current = this.currentParentItem(link);
		if (current) {
			const historic: ToolCall = {
				...current,
				subagent: false,
				canSteer: false,
				canStop: false,
			};
			delete historic.subagentStatus;
			if (historic.status === "running") {
				historic.status = "completed";
				historic.completedAtMs = this.now();
				historic.rawOutput = {
					childSessionId: link.childSessionId,
					status: link.status,
					detached: true,
				};
			}
			this.appendParentItem(link, historic);
		}
		this.db
			.delete(chatSubagentLinks)
			.where(eq(chatSubagentLinks.childSessionId, link.childSessionId))
			.run();
		this.known.delete(link.childSessionId);
		if (link.depth > 0) {
			let frontier = [link.childSessionId];
			while (frontier.length > 0) {
				const descendants = this.db
					.select()
					.from(chatSubagentLinks)
					.where(inArray(chatSubagentLinks.parentSessionId, frontier))
					.all();
				for (const descendant of descendants) {
					this.db
						.update(chatSubagentLinks)
						.set({
							depth: Math.max(1, descendant.depth - link.depth),
							updatedAt: this.now(),
						})
						.where(
							eq(chatSubagentLinks.childSessionId, descendant.childSessionId),
						)
						.run();
				}
				frontier = descendants.map((row) => row.childSessionId);
			}
		}
		return link;
	}

	createdSince(parentSessionId: string, sinceMs: number): number {
		return this.db
			.select({ childSessionId: chatSubagentLinks.childSessionId })
			.from(chatSubagentLinks)
			.where(
				and(
					eq(chatSubagentLinks.parentSessionId, parentSessionId),
					gte(chatSubagentLinks.createdAt, sinceMs),
				),
			)
			.all().length;
	}

	published(envelope: Envelope): void {
		if (!isDurableEnvelope(envelope)) return;
		const { event } = envelope;
		if (
			this.parents.has(envelope.sessionId) &&
			(event.type === "session" ||
				(event.type === "turn" && event.turn.status !== "running"))
		) {
			this.deliverPendingForParent(envelope.sessionId);
		}
		if (!this.isLinked(envelope.sessionId)) return;
		if (event.type === "turn") {
			if (event.turn.status === "running") {
				this.setRunning(envelope.sessionId);
			} else {
				this.complete(envelope.sessionId, event.turn);
			}
			return;
		}
		if (event.type === "session" && event.session.status === "dead") {
			this.reconcile(envelope.sessionId);
		}
	}

	/** A parent agent came back. Give it the completions it missed. */
	parentStarted(parentSessionId: string, predecessorSessionId?: string): void {
		this.adoptForSuccessor(parentSessionId, predecessorSessionId);
		this.deliverPendingForParent(parentSessionId);
	}

	/**
	 * Adopts links from the session this one replaces, when the successor
	 * relation is proven, then leaves delivery to `parentStarted`.
	 */
	adoptForSuccessor(
		successorSessionId: string,
		predecessorSessionId?: string,
	): SubagentTransferResult {
		let predecessor =
			predecessorSessionId ??
			this.options.verifiedPredecessor?.(successorSessionId) ??
			null;
		if (!predecessor && !this.options.verifiedPredecessor) {
			predecessor = this.discoverPredecessor(successorSessionId);
		}
		if (!predecessor || predecessor === successorSessionId) {
			return { transferred: 0 };
		}
		return this.transferToSuccessor({
			predecessorSessionId: predecessor,
			successorSessionId,
		});
	}

	/**
	 * Moves every link of a replaced parent to its successor. Both rows must
	 * prove the same workspace, harness, native session and account. The
	 * successor journal gets the current parent item before the link row
	 * moves, so a crash in between is safe to retry.
	 */
	transferToSuccessor(input: {
		predecessorSessionId: string;
		successorSessionId: string;
	}): SubagentTransferResult {
		const { predecessorSessionId, successorSessionId } = input;
		if (predecessorSessionId === successorSessionId) {
			return { transferred: 0, rejected: "same-session" };
		}
		const predecessor = readSessionRow(this.db, predecessorSessionId);
		const successor = readSessionRow(this.db, successorSessionId);
		if (!predecessor || !successor) {
			return { transferred: 0, rejected: "missing-session" };
		}
		if (predecessor.scopeId !== successor.scopeId) {
			return { transferred: 0, rejected: "workspace-mismatch" };
		}
		if (predecessor.harness !== successor.harness) {
			return { transferred: 0, rejected: "harness-mismatch" };
		}
		if (
			!predecessor.harnessSessionId ||
			predecessor.harnessSessionId !== successor.harnessSessionId
		) {
			return { transferred: 0, rejected: "native-session-mismatch" };
		}
		if (this.options.isSessionLive?.(predecessorSessionId)) {
			return { transferred: 0, rejected: "predecessor-live" };
		}
		const successorAccount =
			this.options.parentAgentConfigId?.(successorSessionId) ??
			successor.agentConfigId;
		if (
			predecessor.agentConfigId &&
			successorAccount &&
			predecessor.agentConfigId !== successorAccount
		) {
			return { transferred: 0, rejected: "account-mismatch" };
		}
		const links = this.db
			.select()
			.from(chatSubagentLinks)
			.where(eq(chatSubagentLinks.parentSessionId, predecessorSessionId))
			.orderBy(asc(chatSubagentLinks.createdAt))
			.all();
		for (const link of links) {
			if (link.childSessionId === successorSessionId) {
				return { transferred: 0, rejected: "successor-is-child" };
			}
			if (link.scopeId !== successor.scopeId) {
				return { transferred: 0, rejected: "workspace-mismatch" };
			}
			const expected = this.expectedAgentConfigId(link);
			if (expected && successorAccount && expected !== successorAccount) {
				return { transferred: 0, rejected: "account-mismatch" };
			}
		}
		let transferred = 0;
		for (const link of links) {
			const moved: SubagentLinkRow = {
				...link,
				parentSessionId: successorSessionId,
				parentTurnId: `paradev-subagent-${link.parentItemId}`,
			};
			this.journalSuccessorItem(link, moved);
			this.db
				.update(chatSubagentLinks)
				.set({
					parentSessionId: successorSessionId,
					parentTurnId: moved.parentTurnId,
					updatedAt: this.now(),
				})
				.where(eq(chatSubagentLinks.childSessionId, link.childSessionId))
				.run();
			this.parents.add(successorSessionId);
			transferred++;
			this.safeDeliver(moved);
		}
		return { transferred };
	}

	private discoverPredecessor(successorSessionId: string): string | null {
		const successor = readSessionRow(this.db, successorSessionId);
		if (!successor?.harnessSessionId) return null;
		const candidates = this.db
			.select({ sessionId: chatSessionsLocal.sessionId })
			.from(chatSessionsLocal)
			.where(
				and(
					eq(chatSessionsLocal.scopeId, successor.scopeId),
					eq(chatSessionsLocal.harness, successor.harness),
					eq(chatSessionsLocal.harnessSessionId, successor.harnessSessionId),
				),
			)
			.all()
			.map((row) => row.sessionId)
			.filter(
				(sessionId) =>
					sessionId !== successorSessionId &&
					!this.options.isSessionLive?.(sessionId) &&
					this.db
						.select({ childSessionId: chatSubagentLinks.childSessionId })
						.from(chatSubagentLinks)
						.where(eq(chatSubagentLinks.parentSessionId, sessionId))
						.get() !== undefined,
			);
		return candidates.length === 1 ? (candidates[0] ?? null) : null;
	}

	private journalSuccessorItem(
		link: SubagentLinkRow,
		moved: SubagentLinkRow,
	): void {
		if (this.currentParentItem(moved)) return;
		const { notified, delivered } = this.parentDeliveryState(link);
		const current = this.currentParentItem(link);
		const rawInput =
			current?.rawInput && typeof current.rawInput === "object"
				? (current.rawInput as Record<string, unknown>)
				: {};
		const base: ToolCall = {
			id: moved.parentItemId,
			kind: "tool_call",
			title: moved.title,
			toolKind: "other",
			toolName: SUBAGENT_TOOL_NAME,
			...current,
			content: current?.content ?? [{ type: "text", text: moved.title }],
			status: TOOL_STATUS[moved.status],
			subagent: true,
			subagentStatus: moved.status,
			canSteer: true,
			canStop: true,
			linkedSessionId: moved.childSessionId,
			rawInput: { ...rawInput, deliveredChildTurnIds: [...delivered] },
			startedAtMs: current?.startedAtMs ?? moved.createdAt,
		};
		for (const entry of notified) {
			this.appendParentItem(moved, {
				...base,
				status: TOOL_STATUS[entry.status],
				subagentStatus: entry.status,
				completedAtMs: current?.completedAtMs ?? this.now(),
				rawOutput: {
					childSessionId: moved.childSessionId,
					childTurnId: entry.key,
					status: entry.status,
					...(entry.result ? { result: entry.result } : {}),
					...(entry.error ? { error: entry.error } : {}),
				},
			});
		}
		if (moved.status === "running") {
			const running: ToolCall = { ...base };
			delete running.completedAtMs;
			delete running.rawOutput;
			this.appendParentItem(moved, running);
		} else if (notified.length === 0) {
			this.appendParentItem(moved, {
				...base,
				completedAtMs: current?.completedAtMs ?? this.now(),
				rawOutput: {
					childSessionId: moved.childSessionId,
					status: moved.status,
				},
			});
		}
	}

	/** Returns how many pending completions reached the parent input path. */
	deliverPendingForParent(parentSessionId: string): number {
		const rows = this.db
			.select()
			.from(chatSubagentLinks)
			.where(eq(chatSubagentLinks.parentSessionId, parentSessionId))
			.orderBy(asc(chatSubagentLinks.createdAt))
			.all();
		if (rows.length > 0) this.parents.add(parentSessionId);
		let delivered = 0;
		for (const row of rows) delivered += this.safeDeliver(row);
		return delivered;
	}

	stopped(sessionId: string): void {
		if (!this.isLinked(sessionId)) return;
		this.reconcile(sessionId, { stopped: true });
	}

	reconcileRunning(): void {
		const rows = this.db
			.select({ childSessionId: chatSubagentLinks.childSessionId })
			.from(chatSubagentLinks)
			.where(eq(chatSubagentLinks.status, "running"))
			.all();
		for (const { childSessionId } of rows) {
			try {
				this.reconcile(childSessionId, { stopped: true });
			} catch (error) {
				console.warn(
					`[chat-runtime] could not reconcile ${childSessionId}`,
					error,
				);
			}
		}
		const links = this.db.select().from(chatSubagentLinks).all();
		for (const link of links) {
			this.parents.add(link.parentSessionId);
			this.safeDeliver(link);
		}
	}

	reconcile(childSessionId: string, { stopped = false } = {}): void {
		const link = this.get(childSessionId);
		if (!link) return;
		const turn = this.lastTurn(childSessionId);
		if (turn) {
			if (turn.status === "running") {
				if (stopped)
					this.complete(childSessionId, { ...turn, status: "interrupted" });
				else this.setRunning(childSessionId);
			} else {
				this.complete(childSessionId, turn);
			}
			return;
		}
		const session = readSessionRow(this.db, childSessionId);
		if (!session) {
			this.finish(link, "failed", "missing");
			return;
		}
		if (session.status === "dead" || stopped) {
			this.finish(link, "failed", `session:${session.updatedAt}`);
		} else if (
			session.status === "running" ||
			session.status === "starting" ||
			session.status === "awaiting_input"
		) {
			this.setRunning(childSessionId);
		}
	}

	private isLinked(sessionId: string): boolean {
		if (this.known.has(sessionId)) return true;
		if (!this.get(sessionId)) return false;
		this.known.add(sessionId);
		return true;
	}

	private linkTimeAgentConfigId(parentSessionId: string): string | null {
		return (
			this.options.parentAgentConfigId?.(parentSessionId) ??
			readSessionRow(this.db, parentSessionId)?.agentConfigId ??
			null
		);
	}

	private setRunning(childSessionId: string): void {
		const link = this.get(childSessionId);
		if (!link) return;
		const latest = this.currentParentItem(link);
		const journaled =
			latest?.status === "running" && latest.subagentStatus === "running";
		if (!journaled) this.appendStatusItem({ ...link, status: "running" });
		if (link.status !== "running") this.update(link, { status: "running" });
	}

	private complete(childSessionId: string, turn: Turn): void {
		const link = this.get(childSessionId);
		if (!link) return;
		this.finish(link, statusForTurn(turn), turn.id, turn);
	}

	private finish(
		link: SubagentLinkRow,
		status: SubagentStatus,
		notifyKey: string,
		turn?: Turn,
	): void {
		const fresh = this.get(link.childSessionId) ?? link;
		const last = turn ? this.lastTurn(fresh.childSessionId) : null;
		if (turn && last && last.id !== turn.id) {
			this.safeDeliver(fresh);
			return;
		}
		const journaled = this.parentDeliveryState(fresh).notified.some(
			(entry) => entry.key === notifyKey,
		);
		const suppressed =
			!journaled &&
			fresh.status === status &&
			fresh.lastNotifiedTurnId !== null &&
			fresh.lastNotifiedTurnId !== notifyKey;
		if (!journaled && !suppressed) {
			this.appendStatusItem({ ...fresh, status }, turn, notifyKey);
		}
		if (fresh.status !== status || fresh.lastNotifiedTurnId !== notifyKey) {
			this.update(fresh, { status, lastNotifiedTurnId: notifyKey });
		}
		this.safeDeliver({ ...fresh, status, lastNotifiedTurnId: notifyKey });
	}

	private safeDeliver(link: SubagentLinkRow): number {
		try {
			return this.deliverPending(link);
		} catch (error) {
			console.warn(
				`[chat-runtime] could not deliver subagent completion for ${link.childSessionId}`,
				error,
			);
			return 0;
		}
	}

	private deliverPending(link: SubagentLinkRow): number {
		const deliver = this.options.deliverToParent;
		if (!deliver) return 0;
		if (link.parentSessionId === link.childSessionId) return 0;
		if (!readSessionRow(this.db, link.parentSessionId)) return 0;
		this.parents.add(link.parentSessionId);
		const { notified, delivered } = this.parentDeliveryState(link);
		const pending = notified.filter((entry) => !delivered.has(entry.key));
		if (pending.length === 0) return 0;
		const expectedAgentConfigId = this.expectedAgentConfigId(link);
		let count = 0;
		for (const entry of pending) {
			const flightKey = `${link.childSessionId}:${entry.key}`;
			if (this.delivering.has(flightKey)) continue;
			this.delivering.add(flightKey);
			let result: SubagentParentDeliveryResult;
			try {
				result = deliver({
					parentSessionId: link.parentSessionId,
					scopeId: link.scopeId,
					childSessionId: link.childSessionId,
					expectedAgentConfigId,
					content: [{ type: "text", text: completionText(link, entry) }],
					clientId: subagentDeliveryClientId(link.childSessionId, entry.key),
				});
			} catch {
				result = { status: "unavailable" };
			} finally {
				this.delivering.delete(flightKey);
			}
			if (result.status !== "delivered") {
				if (result.status === "unavailable" && result.mayHaveJournaled) {
					this.unconfirmed.add(flightKey);
				}
				break;
			}
			this.unconfirmed.delete(flightKey);
			delivered.add(entry.key);
			count++;
		}
		return count;
	}

	private expectedAgentConfigId(link: SubagentLinkRow): string | null {
		const rawInput = this.currentParentItem(link)?.rawInput;
		if (rawInput && typeof rawInput === "object") {
			const value = (rawInput as { parentAgentConfigId?: unknown })
				.parentAgentConfigId;
			if (value === null || typeof value === "string") return value;
		}
		return readSessionRow(this.db, link.parentSessionId)?.agentConfigId ?? null;
	}

	private parentDeliveryState(link: SubagentLinkRow): {
		notified: NotifiedCompletion[];
		delivered: Set<string>;
	} {
		const parent = readSessionRow(this.db, link.parentSessionId);
		if (!parent) return { notified: [], delivered: new Set() };
		const notified: NotifiedCompletion[] = [];
		const seen = new Set<string>();
		const carriedDelivered = new Set<string>();
		for (const event of this.journalEvents(
			link.parentSessionId,
			parent.epoch,
			`%"id":"${link.parentItemId}"%`,
		)) {
			if (event.type !== "item" || event.item.id !== link.parentItemId) {
				continue;
			}
			const item = event.item as ToolCall;
			const carried = (item.rawInput as { deliveredChildTurnIds?: unknown })
				?.deliveredChildTurnIds;
			if (Array.isArray(carried)) {
				for (const key of carried) {
					if (typeof key === "string") carriedDelivered.add(key);
				}
			}
			const raw = item.rawOutput as RawOutput | undefined;
			const status = item.subagentStatus;
			if (
				typeof raw?.childTurnId !== "string" ||
				!status ||
				status === "running" ||
				seen.has(raw.childTurnId)
			) {
				continue;
			}
			seen.add(raw.childTurnId);
			notified.push({
				key: raw.childTurnId,
				status,
				...(typeof raw.result === "string" ? { result: raw.result } : {}),
				...(typeof raw.error === "string" ? { error: raw.error } : {}),
			});
		}
		if (
			notified.length === 0 &&
			link.lastNotifiedTurnId &&
			link.status !== "running"
		) {
			const turn = this.lastTurn(link.childSessionId);
			const result =
				turn?.id === link.lastNotifiedTurnId
					? this.lastAgentText(link.childSessionId, turn.id)
					: undefined;
			notified.push({
				key: link.lastNotifiedTurnId,
				status: link.status,
				...(result ? { result } : {}),
				...(turn?.id === link.lastNotifiedTurnId && turn.error?.message
					? { error: turn.error.message }
					: {}),
			});
		}
		const messages = new Map<
			string,
			{ clientId?: string; discarded?: boolean }
		>();
		for (const event of this.journalEvents(
			link.parentSessionId,
			parent.epoch,
			`%"clientId":"${SUBAGENT_DELIVERY_CLIENT_PREFIX}${link.childSessionId}:%`,
		)) {
			if (event.type !== "item" || event.item.kind !== "user_message") {
				continue;
			}
			messages.set(event.item.id, {
				clientId:
					typeof event.item.clientId === "string"
						? event.item.clientId
						: undefined,
				discarded: event.item.discarded === true,
			});
		}
		const delivered = new Set<string>();
		for (const key of carriedDelivered) {
			if (!this.unconfirmed.has(`${link.childSessionId}:${key}`)) {
				delivered.add(key);
			}
		}
		for (const message of messages.values()) {
			const key = deliveryKeyOfClientId(message.clientId, link.childSessionId);
			if (!key || message.discarded) continue;
			if (this.unconfirmed.has(`${link.childSessionId}:${key}`)) continue;
			delivered.add(key);
		}
		return { notified, delivered };
	}

	private update(
		link: SubagentLinkRow,
		patch: Partial<Pick<SubagentLinkRow, "status" | "lastNotifiedTurnId">>,
	): void {
		this.db
			.update(chatSubagentLinks)
			.set({ ...patch, updatedAt: this.now() })
			.where(eq(chatSubagentLinks.childSessionId, link.childSessionId))
			.run();
	}

	private appendStatusItem(
		link: SubagentLinkRow,
		turn?: Turn,
		notifyKey?: string,
	): void {
		const current = this.currentParentItem(link);
		const now = this.now();
		const result =
			link.status === "running" || !turn
				? undefined
				: this.lastAgentText(link.childSessionId, turn.id);
		const item: ToolCall = {
			id: link.parentItemId,
			kind: "tool_call",
			title: link.title,
			toolKind: "other",
			toolName: SUBAGENT_TOOL_NAME,
			...current,
			content: current?.content ?? [{ type: "text", text: link.title }],
			status: TOOL_STATUS[link.status],
			subagent: true,
			subagentStatus: link.status,
			canSteer: true,
			canStop: true,
			linkedSessionId: link.childSessionId,
			startedAtMs: current?.startedAtMs ?? link.createdAt,
			...(link.status === "running"
				? {}
				: {
						completedAtMs: now,
						rawOutput: {
							childSessionId: link.childSessionId,
							...(notifyKey ? { childTurnId: notifyKey } : {}),
							status: link.status,
							...(result ? { result } : {}),
							...(turn?.error?.message ? { error: turn.error.message } : {}),
						},
					}),
		};
		if (link.status === "running") {
			delete item.completedAtMs;
			delete item.rawOutput;
		}
		this.appendParentItem(link, item);
	}

	private appendParentItem(link: SubagentLinkRow, item: ToolCall): void {
		if (!readSessionRow(this.db, link.parentSessionId)) return;
		const envelope = this.options.journal.appendEnvelope(link.parentSessionId, {
			type: "item",
			turnId: link.parentTurnId,
			item,
		});
		this.options.publish(envelope);
	}

	private currentParentItem(link: SubagentLinkRow): ToolCall | undefined {
		const parent = readSessionRow(this.db, link.parentSessionId);
		if (!parent) return undefined;
		const rows = this.recentEvents(
			link.parentSessionId,
			parent.epoch,
			`%"id":"${link.parentItemId}"%`,
		);
		for (const event of rows) {
			if (event.type === "item" && event.item.id === link.parentItemId) {
				return event.item as ToolCall;
			}
		}
		return undefined;
	}

	private lastTurn(childSessionId: string): Turn | null {
		const session = readSessionRow(this.db, childSessionId);
		if (!session) return null;
		for (const event of this.recentEvents(
			childSessionId,
			session.epoch,
			'%"type":"turn"%',
		)) {
			if (event.type === "turn") return event.turn;
		}
		return null;
	}

	private lastAgentText(
		childSessionId: string,
		turnId: string,
	): string | undefined {
		const session = readSessionRow(this.db, childSessionId);
		if (!session) return undefined;
		for (const event of this.recentEvents(
			childSessionId,
			session.epoch,
			'%"kind":"agent_message"%',
			50,
		)) {
			if (
				event.type === "item" &&
				event.turnId === turnId &&
				event.item.kind === "agent_message" &&
				!event.item.parentItemId &&
				"text" in event.item &&
				typeof event.item.text === "string" &&
				event.item.text
			) {
				return event.item.text.slice(0, RESULT_LIMIT);
			}
		}
		return undefined;
	}

	private journalEvents(
		sessionId: string,
		epoch: string,
		pattern: string,
	): DurableEvent[] {
		const rows = this.db
			.select({ eventJson: chatJournal.eventJson })
			.from(chatJournal)
			.where(
				and(
					eq(chatJournal.sessionId, sessionId),
					eq(chatJournal.epoch, epoch),
					like(chatJournal.eventJson, pattern),
				),
			)
			.orderBy(asc(chatJournal.seq))
			.all();
		const events: DurableEvent[] = [];
		for (const row of rows) {
			try {
				events.push(JSON.parse(row.eventJson) as DurableEvent);
			} catch {}
		}
		return events;
	}

	private recentEvents(
		sessionId: string,
		epoch: string,
		pattern: string,
		limit = 5,
	): DurableEvent[] {
		const rows = this.db
			.select({ eventJson: chatJournal.eventJson })
			.from(chatJournal)
			.where(
				and(
					eq(chatJournal.sessionId, sessionId),
					eq(chatJournal.epoch, epoch),
					like(chatJournal.eventJson, pattern),
				),
			)
			.orderBy(desc(chatJournal.seq))
			.limit(limit)
			.all();
		const events: DurableEvent[] = [];
		for (const row of rows) {
			try {
				events.push(JSON.parse(row.eventJson) as DurableEvent);
			} catch {}
		}
		return events;
	}
}
