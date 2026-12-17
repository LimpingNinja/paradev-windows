import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ChatDb, ChatTakeoverLeaseRow } from "../../db";
import { chatTakeoverLeases } from "../../db";

export type TakeoverState = "starting" | "confirmed" | "released" | "blocked";

export type TakeoverAttempt = {
	leaseKey: string;
	attemptId: string;
	fence: number;
	ownerSessionId: string;
	predecessorSessionId: string | null;
};

export function takeoverLeaseKey(input: {
	scopeId: string;
	harness: string;
	agentConfigId?: string | null;
	identityRevision?: string | null;
	harnessSessionId: string;
}): string {
	return [
		input.scopeId,
		input.harness.toLowerCase(),
		input.identityRevision
			? `revision:${input.identityRevision}`
			: (input.agentConfigId ?? ""),
		input.harnessSessionId,
	].join("\0");
}

export class TakeoverStore {
	constructor(
		private readonly db: ChatDb,
		private readonly now: () => number = Date.now,
	) {}

	acquire(input: {
		leaseKey: string;
		ownerSessionId: string;
		predecessorSessionId?: string | null;
		agentConfigId?: string | null;
	}): TakeoverAttempt {
		return this.db.transaction(() => {
			const existing = this.get(input.leaseKey);
			const at = this.now();
			const attempt: TakeoverAttempt = {
				leaseKey: input.leaseKey,
				attemptId: randomUUID(),
				fence: (existing?.fence ?? 0) + 1,
				ownerSessionId: input.ownerSessionId,
				predecessorSessionId:
					input.predecessorSessionId ??
					(existing && existing.ownerSessionId !== input.ownerSessionId
						? existing.ownerSessionId
						: null),
			};
			const row: ChatTakeoverLeaseRow = {
				leaseKey: input.leaseKey,
				attemptId: attempt.attemptId,
				ownerSessionId: input.ownerSessionId,
				predecessorSessionId: attempt.predecessorSessionId,
				agentConfigId: input.agentConfigId ?? null,
				state: "starting",
				fence: attempt.fence,
				blockedReason: null,
				createdAt: existing?.createdAt ?? at,
				updatedAt: at,
			};
			if (existing) {
				this.db
					.update(chatTakeoverLeases)
					.set(row)
					.where(eq(chatTakeoverLeases.leaseKey, input.leaseKey))
					.run();
			} else {
				this.db.insert(chatTakeoverLeases).values(row).run();
			}
			return attempt;
		});
	}

	get(leaseKey: string): ChatTakeoverLeaseRow | null {
		return (
			this.db
				.select()
				.from(chatTakeoverLeases)
				.where(eq(chatTakeoverLeases.leaseKey, leaseKey))
				.get() ?? null
		);
	}

	/** True when this attempt still owns the lease, so it may act on it. */
	isCurrent(attempt: TakeoverAttempt): boolean {
		const row = this.get(attempt.leaseKey);
		return row?.attemptId === attempt.attemptId && row.fence === attempt.fence;
	}

	confirm(attempt: TakeoverAttempt): boolean {
		const row = this.get(attempt.leaseKey);
		if (!row || row.state === "released" || !this.isCurrent(attempt)) {
			return false;
		}
		this.db
			.update(chatTakeoverLeases)
			.set({ state: "confirmed", blockedReason: null, updatedAt: this.now() })
			.where(eq(chatTakeoverLeases.leaseKey, attempt.leaseKey))
			.run();
		return true;
	}

	block(attempt: TakeoverAttempt, reason: string): boolean {
		const row = this.get(attempt.leaseKey);
		if (!row || row.state === "released" || !this.isCurrent(attempt)) {
			return false;
		}
		this.db
			.update(chatTakeoverLeases)
			.set({ state: "blocked", blockedReason: reason, updatedAt: this.now() })
			.where(eq(chatTakeoverLeases.leaseKey, attempt.leaseKey))
			.run();
		return true;
	}

	release(attempt: TakeoverAttempt): boolean {
		if (!this.isCurrent(attempt)) return false;
		this.db
			.update(chatTakeoverLeases)
			.set({ state: "released", updatedAt: this.now() })
			.where(eq(chatTakeoverLeases.leaseKey, attempt.leaseKey))
			.run();
		return true;
	}

	/** Drops released leases past the retention window; blocked ones stay as evidence. */
	pruneReleased(retentionMs: number): number {
		const cutoff = this.now() - retentionMs;
		const stale = this.db
			.select()
			.from(chatTakeoverLeases)
			.where(eq(chatTakeoverLeases.state, "released"))
			.all()
			.filter((row) => row.updatedAt < cutoff);
		for (const row of stale) {
			this.db
				.delete(chatTakeoverLeases)
				.where(eq(chatTakeoverLeases.leaseKey, row.leaseKey))
				.run();
		}
		return stale.length;
	}

	releaseByOwner(sessionId: string): void {
		this.db
			.update(chatTakeoverLeases)
			.set({ state: "released", updatedAt: this.now() })
			.where(eq(chatTakeoverLeases.ownerSessionId, sessionId))
			.run();
	}
}
