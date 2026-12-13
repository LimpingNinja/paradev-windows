import { createHash } from "node:crypto";
import type { Turn, UserMessage } from "@superset/chat/protocol";
import { and, asc, eq, inArray, lt, ne } from "drizzle-orm";
import type { ChatDb, ChatOperationRow } from "../../db";
import { chatOperations } from "../../db";
import { readSessionRow } from "../../projection";
import { readSince } from "../../replay";

export type OperationState =
	| "pending"
	| "dispatched"
	| "uncertain"
	| "settled"
	| "discarded"
	| "blocked";

export type RecordOperationInput = {
	dedupeKey: string;
	kind: string;
	sessionId?: string | null;
	scopeId?: string | null;
	clientId?: string | null;
	payload: unknown;
	retryOfOperationId?: string | null;
};

export class OperationConflictError extends Error {
	constructor(dedupeKey: string, reason: "payload" | "uncertain" = "payload") {
		super(
			reason === "uncertain"
				? `command ${dedupeKey} has an uncertain outcome`
				: `command ${dedupeKey} was already used with a different payload`,
		);
		this.name = "OperationConflictError";
	}
}

const OPEN_STATES: OperationState[] = [
	"pending",
	"dispatched",
	"uncertain",
	"blocked",
];

const TERMINAL_TURN_STATUSES = new Set<Turn["status"]>([
	"completed",
	"failed",
	"interrupted",
]);

/** Settled operations keep their result for this long, then are pruned at boot. */
export const OPERATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** The journal holds prompt content once an operation settles; the digest stays. */
function trimmedPayload(row: ChatOperationRow): string {
	if (row.kind !== "prompt") return row.payloadJson;
	const parsed = JSON.parse(row.payloadJson) as Record<string, unknown>;
	return JSON.stringify({ ...parsed, content: [] });
}

export function payloadDigest(payload: unknown): string {
	return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/** A stable UUID for a command the host derives, so retries share one identity. */
export function deterministicCommandId(seed: string): string {
	const hex = createHash("sha256").update(seed).digest("hex");
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		`4${hex.slice(13, 16)}`,
		`${((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
		hex.slice(20, 32),
	].join("-");
}

export class OperationStore {
	constructor(
		private readonly db: ChatDb,
		private readonly now: () => number = Date.now,
	) {}

	record(input: RecordOperationInput): {
		operation: ChatOperationRow;
		created: boolean;
	} {
		const digest = payloadDigest(input.payload);
		return this.db.transaction(() => {
			const existing = this.getByDedupeKey(input.dedupeKey);
			if (existing) {
				if (existing.payloadDigest !== digest) {
					throw new OperationConflictError(input.dedupeKey);
				}
				return { operation: existing, created: false };
			}
			const at = this.now();
			const row: ChatOperationRow = {
				operationId: deterministicCommandId(`operation:${input.dedupeKey}`),
				dedupeKey: input.dedupeKey,
				kind: input.kind,
				sessionId: input.sessionId ?? null,
				scopeId: input.scopeId ?? null,
				clientId: input.clientId ?? null,
				itemId: null,
				payloadJson: JSON.stringify(input.payload),
				payloadDigest: digest,
				state: "pending",
				resultJson: null,
				blockedReason: null,
				retryOfOperationId: input.retryOfOperationId ?? null,
				createdAt: at,
				updatedAt: at,
			};
			this.db.insert(chatOperations).values(row).run();
			return { operation: row, created: true };
		});
	}

	getByDedupeKey(dedupeKey: string): ChatOperationRow | null {
		return (
			this.db
				.select()
				.from(chatOperations)
				.where(eq(chatOperations.dedupeKey, dedupeKey))
				.get() ?? null
		);
	}

	getById(operationId: string): ChatOperationRow | null {
		return (
			this.db
				.select()
				.from(chatOperations)
				.where(eq(chatOperations.operationId, operationId))
				.get() ?? null
		);
	}

	listForSession(sessionId: string): ChatOperationRow[] {
		return this.db
			.select()
			.from(chatOperations)
			.where(eq(chatOperations.sessionId, sessionId))
			.orderBy(asc(chatOperations.createdAt))
			.all();
	}

	listOpen(sessionId?: string): ChatOperationRow[] {
		return this.db
			.select()
			.from(chatOperations)
			.where(
				and(
					inArray(chatOperations.state, OPEN_STATES),
					sessionId ? eq(chatOperations.sessionId, sessionId) : undefined,
				),
			)
			.orderBy(asc(chatOperations.createdAt))
			.all();
	}

	bindSession(operationId: string, sessionId: string): void {
		this.db
			.update(chatOperations)
			.set({ sessionId, updatedAt: this.now() })
			.where(eq(chatOperations.operationId, operationId))
			.run();
	}

	complete(
		operationId: string,
		options: {
			result: unknown;
			state: Extract<OperationState, "settled" | "pending" | "dispatched">;
			itemId?: string;
		},
	): void {
		const row = options.state === "settled" ? this.getById(operationId) : null;
		this.db
			.update(chatOperations)
			.set({
				resultJson: JSON.stringify(options.result),
				state: options.state,
				...(row ? { payloadJson: trimmedPayload(row) } : {}),
				...(options.itemId ? { itemId: options.itemId } : {}),
				blockedReason: null,
				updatedAt: this.now(),
			})
			.where(eq(chatOperations.operationId, operationId))
			.run();
	}

	mark(
		operationId: string,
		state: OperationState,
		blockedReason?: string,
	): void {
		const row =
			state === "settled" || state === "discarded"
				? this.getById(operationId)
				: null;
		this.db
			.update(chatOperations)
			.set({
				state,
				blockedReason: blockedReason ?? null,
				...(row ? { payloadJson: trimmedPayload(row) } : {}),
				updatedAt: this.now(),
			})
			.where(eq(chatOperations.operationId, operationId))
			.run();
	}

	/** Drops settled and discarded operations past the retention window. */
	pruneSettled(retentionMs: number = OPERATION_RETENTION_MS): number {
		const cutoff = this.now() - retentionMs;
		return this.db
			.delete(chatOperations)
			.where(
				and(
					inArray(chatOperations.state, ["settled", "discarded"]),
					ne(chatOperations.kind, "identity"),
					lt(chatOperations.updatedAt, cutoff),
				),
			)
			.run().changes;
	}

	identityRevision(sessionId: string, epoch: string): string | null {
		const row = this.getByDedupeKey(`identity:${sessionId}:${epoch}`);
		return row ? this.payload<{ revision: string }>(row).revision : null;
	}

	bindIdentity(sessionId: string, epoch: string, revision: string): void {
		const { operation } = this.record({
			kind: "identity",
			dedupeKey: `identity:${sessionId}:${epoch}`,
			sessionId,
			payload: { revision },
		});
		this.mark(operation.operationId, "settled");
	}

	/** Explicit user discard. A settled operation keeps its outcome. */
	discard(operationId: string): ChatOperationRow | null {
		const row = this.getById(operationId);
		if (!row || row.state === "settled" || row.state === "discarded") {
			return row;
		}
		this.mark(operationId, "discarded");
		return this.getById(operationId);
	}

	noteDispatch(operationId: string, itemId: string, steering: boolean): void {
		const operation = this.getById(operationId);
		if (!operation || operation.state === "discarded") return;
		const payload = {
			...(JSON.parse(operation.payloadJson) as Record<string, unknown>),
			awaitingSteer: steering,
		};
		this.db
			.update(chatOperations)
			.set({
				payloadJson: JSON.stringify(payload),
				itemId,
				state: "dispatched",
				updatedAt: this.now(),
			})
			.where(eq(chatOperations.operationId, operation.operationId))
			.run();
	}

	updateContent(operationId: string, content: UserMessage["content"]): void {
		const operation = this.getById(operationId);
		if (
			!operation ||
			operation.state === "discarded" ||
			operation.state === "settled"
		)
			return;
		this.db
			.update(chatOperations)
			.set({
				payloadJson: JSON.stringify({
					...this.payload<Record<string, unknown>>(operation),
					content,
				}),
				updatedAt: this.now(),
			})
			.where(eq(chatOperations.operationId, operationId))
			.run();
	}

	remove(operationId: string): void {
		this.db
			.delete(chatOperations)
			.where(eq(chatOperations.operationId, operationId))
			.run();
	}

	result<T>(operation: ChatOperationRow): T | null {
		return operation.resultJson
			? (JSON.parse(operation.resultJson) as T)
			: null;
	}

	payload<T>(operation: ChatOperationRow): T {
		return JSON.parse(operation.payloadJson) as T;
	}

	/**
	 * Settles open operations against the journal. A delivered prompt whose
	 * turn never settled and whose session is not live becomes `uncertain`:
	 * the vendor may have run it, so nothing may resend it automatically.
	 */
	reconcile(options: {
		isLive: (sessionId: string) => boolean;
		sessionId?: string;
	}): void {
		const bySession = new Map<string, ChatOperationRow[]>();
		for (const operation of this.listOpen(options.sessionId)) {
			if (!operation.sessionId) continue;
			if (operation.kind !== "prompt") {
				if (
					operation.state === "dispatched" &&
					!options.isLive(operation.sessionId)
				) {
					this.mark(operation.operationId, "uncertain", "delivery_unknown");
				}
				continue;
			}
			const group = bySession.get(operation.sessionId) ?? [];
			group.push(operation);
			bySession.set(operation.sessionId, group);
		}
		for (const [sessionId, operations] of bySession) {
			this.reconcileSession(sessionId, operations, options.isLive(sessionId));
		}
	}

	private reconcileSession(
		sessionId: string,
		operations: ChatOperationRow[],
		live: boolean,
	): void {
		const row = readSessionRow(this.db, sessionId);
		if (!row) {
			for (const operation of operations) {
				if (operation.state !== "blocked") {
					this.mark(operation.operationId, "blocked", "session_missing");
				}
			}
			return;
		}
		const replay = readSince(this.db, sessionId, { epoch: row.epoch, seq: 0 });
		if (!replay.ok) {
			for (const operation of operations) {
				this.mark(operation.operationId, "blocked", "journal_unreadable");
			}
			return;
		}
		const items = new Map<string, { item: UserMessage; turnId: string }>();
		const byClientId = new Map<string, string>();
		const turns = new Map<string, Turn>();
		for (const { event } of replay.envelopes) {
			if (event.type === "turn") turns.set(event.turn.id, event.turn);
			if (event.type !== "item" || event.item.kind !== "user_message") {
				continue;
			}
			const item = event.item as UserMessage;
			items.set(item.id, { item, turnId: event.turnId });
			if (item.clientId) byClientId.set(item.clientId, item.id);
		}
		for (const operation of operations) {
			if (operation.kind !== "prompt") continue;
			const itemId =
				operation.itemId ??
				(operation.clientId ? byClientId.get(operation.clientId) : undefined);
			const found = itemId ? items.get(itemId) : undefined;
			if (!found) {
				// Every dispatch journals its item first, so no item means the
				// prompt never reached the agent and is safe to offer again.
				if (
					!live &&
					operation.state !== "pending" &&
					operation.state !== "uncertain"
				) {
					this.mark(operation.operationId, "pending");
				}
				continue;
			}
			if (operation.itemId !== found.item.id) {
				this.db
					.update(chatOperations)
					.set({ itemId: found.item.id, updatedAt: this.now() })
					.where(eq(chatOperations.operationId, operation.operationId))
					.run();
			}
			if (found.item.discarded) {
				this.mark(operation.operationId, "discarded");
				continue;
			}
			if (found.item.queued) {
				if (operation.state !== "pending") {
					this.mark(operation.operationId, "pending");
				}
				continue;
			}
			const { awaitingSteer } = this.payload<{ awaitingSteer?: boolean }>(
				operation,
			);
			const turn = turns.get(found.turnId);
			if (awaitingSteer) {
				if (!live)
					this.mark(operation.operationId, "uncertain", "delivery_unknown");
			} else if (
				turn &&
				(TERMINAL_TURN_STATUSES.has(turn.status) ||
					(!live && turn.status === "running"))
			) {
				// A started turn proves delivery; its interruption is the
				// session's recovery state, not this prompt's uncertainty.
				this.mark(operation.operationId, "settled");
			} else if (!live) {
				this.mark(operation.operationId, "uncertain", "delivery_unknown");
			}
		}
	}
}

export function openOperationsFor(
	db: ChatDb,
	sessionId: string,
): ChatOperationRow[] {
	return db
		.select()
		.from(chatOperations)
		.where(
			and(
				eq(chatOperations.sessionId, sessionId),
				inArray(chatOperations.state, OPEN_STATES),
			),
		)
		.orderBy(asc(chatOperations.createdAt))
		.all();
}
