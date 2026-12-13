import type { SessionStatus, SubagentStatus } from "@superset/chat/protocol";
import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const CHAT_DB_FILENAME = "chat.db";

export const chatJournal = sqliteTable(
	"chat_journal",
	{
		sessionId: text("session_id").notNull(),
		epoch: text().notNull(),
		seq: integer().notNull(),
		ts: integer().notNull(),
		eventJson: text("event_json").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.sessionId, table.epoch, table.seq] }),
	],
);

export const chatSessionsLocal = sqliteTable(
	"chat_sessions_local",
	{
		sessionId: text("session_id").primaryKey(),
		scopeId: text("scope_id").notNull(),
		harness: text().notNull(),
		harnessSessionId: text("harness_session_id"),
		/** The host agent config the chat launched with; its env picks the account. */
		agentConfigId: text("agent_config_id"),
		launchTerminalId: text("terminal_id"),
		epoch: text().notNull(),
		status: text().$type<SessionStatus>().notNull(),
		title: text(),
		queuedCount: integer("queued_count").notNull().default(0),
		updatedAt: integer("updated_at").notNull(),
		closedAt: integer("closed_at").default(0),
		closedByUser: integer("closed_by_user", { mode: "boolean" })
			.notNull()
			.default(false),
	},
	(table) => [index("chat_sessions_local_scope_id_idx").on(table.scopeId)],
);

/** How far a session's journal has been pushed to the cloud, per epoch. */
export const chatSyncState = sqliteTable("chat_sync_state", {
	sessionId: text("session_id").primaryKey(),
	epoch: text().notNull(),
	pushedSeq: integer("pushed_seq").notNull().default(0),
	updatedAt: integer("updated_at").notNull(),
});

export type JournalRow = typeof chatJournal.$inferSelect;
export type SyncStateRow = typeof chatSyncState.$inferSelect;
export type ChatSessionRow = typeof chatSessionsLocal.$inferSelect;

/**
 * A host-accepted command, recorded before it is dispatched. The dedupe key
 * stays stable across a restart, so a retry replays the stored result
 * instead of sending the work again.
 */
export const chatOperations = sqliteTable(
	"chat_operations",
	{
		operationId: text("operation_id").primaryKey(),
		dedupeKey: text("dedupe_key").notNull().unique(),
		kind: text().notNull(),
		sessionId: text("session_id"),
		scopeId: text("scope_id"),
		clientId: text("client_id"),
		itemId: text("item_id"),
		payloadJson: text("payload_json").notNull(),
		payloadDigest: text("payload_digest").notNull(),
		state: text().notNull(),
		resultJson: text("result_json"),
		blockedReason: text("blocked_reason"),
		retryOfOperationId: text("retry_of_operation_id"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		index("chat_operations_session_id_idx").on(table.sessionId),
		index("chat_operations_state_idx").on(table.state),
	],
);

export type ChatOperationRow = typeof chatOperations.$inferSelect;

/**
 * Which local session currently owns a native conversation under one agent
 * config. A takeover supersedes the lease with a higher fence; only the
 * current attempt may retire its predecessor, and only once it has started.
 */
export const chatTakeoverLeases = sqliteTable("chat_takeover_leases", {
	leaseKey: text("lease_key").primaryKey(),
	attemptId: text("attempt_id").notNull(),
	ownerSessionId: text("owner_session_id").notNull(),
	predecessorSessionId: text("predecessor_session_id"),
	agentConfigId: text("agent_config_id"),
	state: text().notNull(),
	fence: integer().notNull().default(1),
	blockedReason: text("blocked_reason"),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export type ChatTakeoverLeaseRow = typeof chatTakeoverLeases.$inferSelect;

export const chatSubagentLinks = sqliteTable(
	"chat_subagent_links",
	{
		childSessionId: text("child_session_id").primaryKey(),
		parentSessionId: text("parent_session_id").notNull(),
		parentItemId: text("parent_item_id").notNull(),
		/** The parent turn the linked item is journaled under. */
		parentTurnId: text("parent_turn_id").notNull(),
		scopeId: text("scope_id").notNull(),
		agent: text().notNull(),
		title: text().notNull(),
		status: text().$type<SubagentStatus>().notNull(),
		depth: integer().notNull(),
		commandId: text("command_id"),
		/** The last child turn the parent already got a completion for. */
		lastNotifiedTurnId: text("last_notified_turn_id"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		index("chat_subagent_links_parent_id_idx").on(table.parentSessionId),
		uniqueIndex("chat_subagent_links_command_id_idx").on(table.commandId),
	],
);

export type SubagentLinkRow = typeof chatSubagentLinks.$inferSelect;

export const chatSubagentCommands = sqliteTable(
	"chat_subagent_commands",
	{
		commandId: text("command_id").primaryKey(),
		kind: text().notNull(),
		digest: text().notNull(),
		scopeId: text("scope_id").notNull(),
		parentSessionId: text("parent_session_id"),
		childSessionId: text("child_session_id"),
		parentItemId: text("parent_item_id"),
		parentTurnId: text("parent_turn_id"),
		title: text(),
		depth: integer(),
		status: text().notNull(),
		resultJson: text("result_json"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		index("chat_subagent_commands_parent_id_idx").on(table.parentSessionId),
	],
);

export type SubagentCommandRow = typeof chatSubagentCommands.$inferSelect;

/** The model, effort and mode the user last picked for each harness. */
export const chatSelections = sqliteTable(
	"chat_selections",
	{
		harness: text().notNull(),
		category: text().notNull(),
		value: text().notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.harness, table.category] })],
);
