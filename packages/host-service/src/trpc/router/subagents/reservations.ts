import { createHash } from "node:crypto";
import type { ChatDb, SubagentCommandRow } from "@superset/chat-runtime";
import { chatSubagentCommands } from "@superset/chat-runtime";
import { and, eq, gte } from "drizzle-orm";

export type SubagentCommandKind = "create" | "send";
export type SubagentCommandStatus = "reserved" | "dispatched" | "failed";

export type ReserveSubagentCommand = {
	commandId: string;
	kind: SubagentCommandKind;
	digest: string;
	scopeId: string;
	parentSessionId?: string;
	childSessionId?: string;
	parentItemId?: string;
	parentTurnId?: string;
	title?: string;
	depth?: number;
};

export function digestSubagentCommand(parts: Record<string, string>): string {
	const canonical = JSON.stringify(
		Object.keys(parts)
			.sort()
			.map((key) => [key, parts[key]]),
	);
	return createHash("sha256").update(canonical).digest("hex");
}

/** A stable UUID for one caller key on one child, so command dedupe cannot cross children. */
export function scopedCommandId(
	childSessionId: string,
	commandId: string,
	kind: SubagentCommandKind = "send",
): string {
	const hex = createHash("sha256")
		.update(`${kind}:${childSessionId}:${commandId}`)
		.digest("hex")
		.slice(0, 32)
		.split("");
	hex[12] = "5";
	hex[16] = "8";
	const flat = hex.join("");
	return `${flat.slice(0, 8)}-${flat.slice(8, 12)}-${flat.slice(12, 16)}-${flat.slice(16, 20)}-${flat.slice(20)}`;
}

export function getSubagentCommand(
	db: ChatDb,
	commandId: string,
): SubagentCommandRow | null {
	return (
		db
			.select()
			.from(chatSubagentCommands)
			.where(eq(chatSubagentCommands.commandId, commandId))
			.get() ?? null
	);
}

export function reserveSubagentCommand(
	db: ChatDb,
	input: ReserveSubagentCommand,
	now = Date.now(),
): SubagentCommandRow {
	const row: SubagentCommandRow = {
		commandId: input.commandId,
		kind: input.kind,
		digest: input.digest,
		scopeId: input.scopeId,
		parentSessionId: input.parentSessionId ?? null,
		childSessionId: input.childSessionId ?? null,
		parentItemId: input.parentItemId ?? null,
		parentTurnId: input.parentTurnId ?? null,
		title: input.title ?? null,
		depth: input.depth ?? null,
		status: "reserved",
		resultJson: null,
		createdAt: now,
		updatedAt: now,
	};
	db.insert(chatSubagentCommands).values(row).run();
	return row;
}

/** A failed dispatch may be tried again under the same key and digest. */
export function reserveAgainSubagentCommand(
	db: ChatDb,
	commandId: string,
	patch: Partial<
		Pick<
			SubagentCommandRow,
			"childSessionId" | "parentItemId" | "parentTurnId" | "title" | "depth"
		>
	>,
	now = Date.now(),
): void {
	db.update(chatSubagentCommands)
		.set({ ...patch, status: "reserved", resultJson: null, updatedAt: now })
		.where(eq(chatSubagentCommands.commandId, commandId))
		.run();
}

export function settleSubagentCommand(
	db: ChatDb,
	commandId: string,
	status: Extract<SubagentCommandStatus, "dispatched" | "failed">,
	patch: { childSessionId?: string; result?: unknown } = {},
	now = Date.now(),
): void {
	db.update(chatSubagentCommands)
		.set({
			status,
			...(patch.childSessionId ? { childSessionId: patch.childSessionId } : {}),
			...(patch.result === undefined
				? {}
				: { resultJson: JSON.stringify(patch.result) }),
			updatedAt: now,
		})
		.where(eq(chatSubagentCommands.commandId, commandId))
		.run();
}

export function reservedCreatesForParent(
	db: ChatDb,
	parentSessionId: string,
): SubagentCommandRow[] {
	return db
		.select()
		.from(chatSubagentCommands)
		.where(
			and(
				eq(chatSubagentCommands.parentSessionId, parentSessionId),
				eq(chatSubagentCommands.kind, "create"),
				eq(chatSubagentCommands.status, "reserved"),
			),
		)
		.all();
}

export function createsSinceForParent(
	db: ChatDb,
	parentSessionId: string,
	sinceMs: number,
): number {
	return db
		.select({ commandId: chatSubagentCommands.commandId })
		.from(chatSubagentCommands)
		.where(
			and(
				eq(chatSubagentCommands.parentSessionId, parentSessionId),
				eq(chatSubagentCommands.kind, "create"),
				gte(chatSubagentCommands.createdAt, sinceMs),
			),
		)
		.all().length;
}

const inFlight = new WeakMap<ChatDb, Map<string, Promise<unknown>>>();

/** Concurrent calls with one key in this process share one dispatch. */
export function coalesceSubagentCommand<T>(
	db: ChatDb,
	commandId: string,
	run: () => Promise<T>,
): Promise<T> {
	let pending = inFlight.get(db);
	if (!pending) {
		pending = new Map();
		inFlight.set(db, pending);
	}
	const existing = pending.get(commandId) as Promise<T> | undefined;
	if (existing) return existing;
	const promise = run().finally(() => {
		if (pending.get(commandId) === promise) pending.delete(commandId);
	});
	pending.set(commandId, promise);
	return promise;
}

export function subagentCommandInFlight(
	db: ChatDb,
	commandId: string,
): boolean {
	return inFlight.get(db)?.has(commandId) ?? false;
}
