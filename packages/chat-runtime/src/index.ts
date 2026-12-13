import { and, eq } from "drizzle-orm";
import type { ChatCheckpoints } from "./checkpoints";
import type { ChatCommands, CommandsOptions } from "./commands";
import { CommandDedupe, createCommands } from "./commands";
import type { ChatDb, OpenChatDb } from "./db";
import { chatTakeoverLeases, createChatDb } from "./db";
import type { ChatJournalOptions } from "./journal";
import { ChatJournal } from "./journal";
import { ChatSessionStore, readSessionRow } from "./projection";
import {
	OPERATION_RETENTION_MS,
	OperationStore,
	TakeoverStore,
} from "./recovery";
import { SelectionMemory } from "./selections";
import type { HarnessRegistry, LiveSessionObserver } from "./sessions";
import { LiveSessionRegistry } from "./sessions";
import type { Schedule, Sink, SubscribeOptions, Subscription } from "./stream";
import { SubagentItems, SubscriptionHub } from "./stream";
import { SubagentLinks } from "./subagents";

export * from "./checkpoints";
export * from "./commands";
export * from "./db";
export * from "./harness";
export * from "./journal";
export * from "./projection";
export * from "./providerWorker";
export * from "./recovery";
export * from "./replay";
export * from "./router";
export * from "./selections";
export * from "./sessions";
export * from "./stream";
export * from "./subagents";

export type ChatRuntimeOptions = {
	identityRevision?: CommandsOptions["identityRevision"];
	dataDir: string;
	migrationsFolder?: string;
	openDatabase?: OpenChatDb;
	harnesses?: HarnessRegistry;
	observer?: LiveSessionObserver;
	checkpoints?: ChatCheckpoints;
	schedule?: Schedule;
	bootstrapLimit?: number;
	dedupeCapacity?: number;
	onSessionChanged?: ChatJournalOptions["onSessionChanged"];
	onAppend?: ChatJournalOptions["onAppend"];
	usageLimitGraceMs?: number;
};

export type ChatRuntime = {
	journal: ChatJournal;
	sessions: ChatSessionStore;
	operations: OperationStore;
	takeovers: TakeoverStore;
	db: ChatDb;
	live: LiveSessionRegistry;
	subscriptions: SubscriptionHub;
	commands: ChatCommands;
	subagents: SubagentLinks;
	subscribe(
		sessionId: string,
		options: SubscribeOptions,
		sink: Sink,
	): Subscription;
	dispose(): Promise<void>;
};

export function createChatRuntime(options: ChatRuntimeOptions): ChatRuntime {
	const db = (options.openDatabase ?? createChatDb)({
		dataDir: options.dataDir,
		migrationsFolder: options.migrationsFolder,
	});
	const journal = new ChatJournal(db, {
		onSessionChanged: options.onSessionChanged,
		onAppend: options.onAppend,
	});
	journal.settleAllStranded(Date.now());
	const operations = new OperationStore(db);
	const takeovers = new TakeoverStore(db);
	const sessions = new ChatSessionStore(db);
	const subagentItems = new SubagentItems(db);
	const subscriptions = new SubscriptionHub(db, {
		schedule: options.schedule,
		bootstrapLimit: options.bootstrapLimit,
		subagentItems,
	});
	const liveRef: { current: LiveSessionRegistry | null } = { current: null };
	const subagents = new SubagentLinks(db, {
		journal,
		publish: (envelope) => subscriptions.publish(envelope),
		parentAgentConfigId: (parentSessionId) =>
			liveRef.current?.get(parentSessionId)?.agentConfigId ??
			readSessionRow(db, parentSessionId)?.agentConfigId ??
			null,
		cancelChild: ({ childSessionId }) => {
			const session = liveRef.current?.get(childSessionId);
			if (!session || session.state.status === "dead") return false;
			const hasWork =
				session.busy ||
				session.queuedCount > 0 ||
				session.turn?.status === "running";
			const held = session.pauseHeldPrompts();
			if (!held && !hasWork) return false;
			if (hasWork) session.cancelTurn(session.turn?.id, true);
			return true;
		},
		isSessionLive: (sessionId) => {
			const session = liveRef.current?.get(sessionId);
			return (
				session !== null &&
				session !== undefined &&
				session.state.status !== "dead"
			);
		},
		verifiedPredecessor: (successorSessionId) =>
			db
				.select({
					predecessorSessionId: chatTakeoverLeases.predecessorSessionId,
				})
				.from(chatTakeoverLeases)
				.where(
					and(
						eq(chatTakeoverLeases.ownerSessionId, successorSessionId),
						eq(chatTakeoverLeases.state, "confirmed"),
					),
				)
				.get()?.predecessorSessionId ?? null,
		deliverToParent: (input) => {
			const session = liveRef.current?.get(input.parentSessionId);
			if (!session || session.state.status === "dead") {
				return { status: "unavailable" };
			}
			if (session.scopeId !== input.scopeId) {
				return { status: "unavailable" };
			}
			const actualAgentConfigId =
				session.agentConfigId ??
				readSessionRow(db, input.parentSessionId)?.agentConfigId ??
				null;
			if (
				input.expectedAgentConfigId &&
				actualAgentConfigId &&
				actualAgentConfigId !== input.expectedAgentConfigId
			) {
				return { status: "wrong-account" };
			}
			try {
				const result = session.prompt(input.content, input.clientId);
				return { status: "delivered", queued: result.queued };
			} catch {
				return { status: "unavailable", mayHaveJournaled: true };
			}
		},
	});
	const subagentFailed = (error: unknown) =>
		console.warn("[chat-runtime] subagent link update failed", error);
	const observer: LiveSessionObserver = {
		started: (started) => {
			const parentBecameAvailable = () => {
				try {
					subagents.parentStarted(started.sessionId);
				} catch (error) {
					subagentFailed(error);
				}
			};
			queueMicrotask(parentBecameAvailable);
			void liveRef.current
				?.get(started.sessionId)
				?.whenStarted()
				.then((didStart) => {
					if (didStart) queueMicrotask(parentBecameAvailable);
				});
			options.observer?.started(started);
		},
		published: (envelope, session) => {
			try {
				subagents.published(envelope);
			} catch (error) {
				subagentFailed(error);
			}
			options.observer?.published(envelope, session);
		},
		stopped: (sessionId) => {
			try {
				subagents.stopped(sessionId);
				subagents.parentUserClosed(sessionId);
			} catch (error) {
				subagentFailed(error);
			}
			options.observer?.stopped(sessionId);
		},
	};
	const live = new LiveSessionRegistry({
		identityRevision: options.identityRevision,
		journal,
		operations,
		publish: (envelope) => subscriptions.publish(envelope),
		harnesses: options.harnesses ?? new Map(),
		observer,
		usageLimitGraceMs: options.usageLimitGraceMs,
		checkpoints: options.checkpoints,
	});
	liveRef.current = live;
	operations.reconcile({
		isLive: (sessionId) => {
			const session = live.get(sessionId);
			return session !== null && session.state.status !== "dead";
		},
	});
	operations.pruneSettled(OPERATION_RETENTION_MS);
	takeovers.pruneReleased(OPERATION_RETENTION_MS);
	const commands = createCommands({
		identityRevision: options.identityRevision,
		journal,
		db,
		sessions,
		live,
		checkpoints: options.checkpoints,
		dedupe: new CommandDedupe(options.dedupeCapacity),
		operations,
		takeovers,
		subagentItems,
		selections: new SelectionMemory(db),
	});

	subagents.reconcileRunning();

	return {
		journal,
		sessions,
		operations,
		takeovers,
		db,
		live,
		subscriptions,
		commands,
		subagents,
		subscribe: (sessionId, subscribeOptions, sink) =>
			subscriptions.subscribe(sessionId, subscribeOptions, sink),
		dispose: async () => {
			try {
				await live.disposeAll();
			} finally {
				try {
					subscriptions.dispose();
				} finally {
					db.$client.close();
				}
			}
		},
	};
}
