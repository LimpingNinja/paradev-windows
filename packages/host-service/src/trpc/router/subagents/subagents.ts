import { randomUUID } from "node:crypto";
import { presetForChatHarness } from "@superset/chat/core";
import {
	cursorSchema,
	isDurableEnvelope,
	userMessageSchema,
} from "@superset/chat/protocol";
import type {
	ChatRuntime,
	LiveSession,
	SubagentCommandRow,
	SubagentLinkRow,
	SubagentLinkView,
} from "@superset/chat-runtime";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { HostDb } from "../../../db";
import {
	chatLaunchPresetId,
	resolveHostAgentConfig,
} from "../../../terminal-agents/agent-config";
import type { HostServiceContext } from "../../../types";
import { protectedProcedure, router } from "../../index";
import { chatLaunchTarget } from "../agents/agents";
import {
	createChatSessionInWorkspace,
	requireChatSession,
} from "../sessions/session-service";
import { sessionsClientId } from "../sessions/utils/sessionsClientId";
import { seedDefaultsIfEmpty } from "../settings/agent-configs";
import {
	presetIdForSession,
	requireChildWithinParentCeiling,
	resolveChildMode,
	resolveSubagentProviders,
	type SubagentProviderDescriptor,
	type SubagentProviders,
	sessionMode,
} from "./modeCeiling";
import {
	coalesceSubagentCommand,
	createsSinceForParent,
	digestSubagentCommand,
	getSubagentCommand,
	reserveAgainSubagentCommand,
	reservedCreatesForParent,
	reserveSubagentCommand,
	type SubagentCommandKind,
	scopedCommandId,
	settleSubagentCommand,
	subagentCommandInFlight,
} from "./reservations";

export const MAX_SUBAGENT_DEPTH = 3;
export const MAX_ACTIVE_SUBAGENTS_PER_PARENT = 8;
export const MAX_SUBAGENT_CREATES_PER_MINUTE = 20;

const CREATE_WINDOW_MS = 60_000;
const TITLE_LIMIT = 80;
const STOP_WAIT_MS = 300;
const pendingStops = new WeakSet<LiveSession>();

type SessionContext = Pick<
	HostServiceContext,
	"db" | "runtime" | "terminalAgentStore"
>;

type CreateResult = {
	childSessionId: string;
	parentSessionId: string;
	parentItemId: string;
};

function linkResult(link: SubagentLinkRow): CreateResult {
	return {
		childSessionId: link.childSessionId,
		parentSessionId: link.parentSessionId,
		parentItemId: link.parentItemId,
	};
}

function assertSameCommand(
	existing: SubagentCommandRow | null,
	kind: SubagentCommandKind,
	digest: string,
): void {
	if (existing && (existing.kind !== kind || existing.digest !== digest))
		throw new TRPCError({
			code: "CONFLICT",
			message:
				"This commandId was already used for a different subagent request.",
		});
}

function replayResult<T>(row: SubagentCommandRow): T | null {
	if (!row.resultJson) return null;
	try {
		return JSON.parse(row.resultJson) as T;
	} catch {
		return null;
	}
}

function hasInitialPrompt(
	chat: ChatRuntime,
	sessionId: string,
	commandId: string,
) {
	const result = chat.commands.getOutline({ sessionId });
	if (!result.ok) return false;
	const clientId = sessionsClientId(
		scopedCommandId(sessionId, commandId, "create"),
	);
	return result.outline.items.some(({ item }) => {
		if (item.kind !== "user_message") return false;
		const message = userMessageSchema.safeParse(item);
		return (
			message.success &&
			message.data.clientId === clientId &&
			!message.data.discarded
		);
	});
}

function requireSubagentChild(
	ctx: SessionContext,
	workspaceId: string,
	childSessionId: string,
) {
	const result = requireChatSession(ctx, workspaceId, childSessionId);
	const link = result.chat.subagents.get(childSessionId);
	if (!link || link.scopeId !== workspaceId)
		throw new TRPCError({
			code: "NOT_FOUND",
			message: `Subagent ${childSessionId} not found in workspace ${workspaceId}.`,
		});
	return { ...result, link };
}

const linkedChildInput = z.object({
	workspaceId: z.string().uuid(),
	parentSessionId: z.string().min(1),
	childSessionId: z.string().min(1),
});

function requireLinkedChild(
	ctx: SessionContext,
	input: z.infer<typeof linkedChildInput>,
) {
	requireChatSession(ctx, input.workspaceId, input.parentSessionId);
	const result = requireSubagentChild(
		ctx,
		input.workspaceId,
		input.childSessionId,
	);
	if (result.link.parentSessionId !== input.parentSessionId)
		throw new TRPCError({
			code: "NOT_FOUND",
			message: `Subagent ${input.childSessionId} not found in workspace ${input.workspaceId}.`,
		});
	return result;
}

function titleFor(prompt: string, title: string | undefined): string {
	if (title) return title;
	const line = prompt
		.split("\n")
		.map((part) => part.trim())
		.find(Boolean);
	return line ? line.slice(0, TITLE_LIMIT) : "Subagent";
}

function subtreeActive(
	chat: ChatRuntime,
	workspaceId: string,
	sessionId: string,
	seen = new Set<string>(),
): boolean {
	if (seen.has(sessionId)) return false;
	seen.add(sessionId);
	return chat.subagents
		.listForParent(workspaceId, sessionId)
		.some(
			(view) =>
				childIsActive(chat, view) ||
				subtreeActive(chat, workspaceId, view.childSessionId, seen),
		);
}

function childIsActive(chat: ChatRuntime, view: SubagentLinkView): boolean {
	const live = chat.live.get(view.childSessionId);
	if (!live || live.state.status === "dead") return false;
	return (
		live.busy ||
		view.status === "running" ||
		live.state.status === "starting" ||
		live.state.status === "running" ||
		live.state.status === "awaiting_input"
	);
}

/** Running, starting and queued children plus creates reserved but not yet linked. */
function activeSlots(
	chat: ChatRuntime,
	workspaceId: string,
	parentSessionId: string,
): { count: number; views: SubagentLinkView[] } {
	const views = chat.subagents.listForParent(workspaceId, parentSessionId);
	const linked = new Set(views.map((view) => view.childSessionId));
	let count = views.filter((view) => childIsActive(chat, view)).length;
	for (const reserved of reservedCreatesForParent(chat.db, parentSessionId)) {
		const childId = reserved.childSessionId;
		if (childId && linked.has(childId)) continue;
		if (subagentCommandInFlight(chat.db, `create:${reserved.commandId}`)) {
			count++;
		} else if (!childId || !chat.sessions.get(childId)) {
			settleSubagentCommand(chat.db, reserved.commandId, "failed");
		} else if (chat.live.get(childId)?.busy) {
			count++;
		}
	}
	return { count, views };
}

const childInput = z.object({
	workspaceId: z.string().uuid(),
	childSessionId: z.string().min(1),
});

// Some adapters ignore cancel until the first turn has an ID.
function cancelOnTurnStart(chat: ChatRuntime, live: LiveSession) {
	if (pendingStops.has(live)) return;
	const id = live.sessionId;
	pendingStops.add(live);
	const subscription = chat.subscribe(
		id,
		{ since: chat.journal.cursor(id), deltas: [] },
		{
			send(envelope) {
				if (!isDurableEnvelope(envelope)) return;
				const active =
					chat.live.get(id) === live &&
					live.state.status !== "dead" &&
					live.busy;
				const { event } = envelope;
				if (active && event.type !== "turn") return;
				subscription.unsubscribe();
				pendingStops.delete(live);
				if (active && event.type === "turn" && event.turn.status === "running")
					live.cancelTurn(event.turn.id, true);
			},
			close: () => pendingStops.delete(live),
		},
	);
}

export type SubagentsRouterOptions = {
	/** Ready dynamic provider descriptors, read per request when a function. */
	providers?: SubagentProviders;
};

export function createSubagentsRouter(options: SubagentsRouterOptions = {}) {
	const providersOf = (db: HostDb): readonly SubagentProviderDescriptor[] =>
		resolveSubagentProviders(options.providers, db);
	return router({
		create: protectedProcedure
			.input(
				z
					.object({
						workspaceId: z.string().uuid(),
						parentSessionId: z.string().min(1),
						agent: z.string().min(1),
						prompt: z.string().refine((prompt) => prompt.trim().length > 0, {
							message: "A subagent needs a prompt",
						}),
						model: z.string().min(1).optional(),
						effort: z.string().min(1).optional(),
						mode: z.string().min(1).optional(),
						title: z.string().min(1).max(TITLE_LIMIT).optional(),
						commandId: z.string().min(1).max(200).optional(),
					})
					.strict(),
			)
			.mutation(async ({ ctx, input }) => {
				const { chat } = requireChatSession(
					ctx,
					input.workspaceId,
					input.parentSessionId,
				);
				seedDefaultsIfEmpty(ctx.db);
				const target = chatLaunchTarget(ctx.db, {
					workspaceId: input.workspaceId,
					agent: input.agent,
					prompt: input.prompt,
					surface: "chat",
					model: input.model,
				});
				if (!target)
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: `Agent ${input.agent} cannot be used with chat. No terminal was launched.`,
					});
				const providers = providersOf(ctx.db);
				const config = resolveHostAgentConfig(ctx.db, input.agent);
				const dynamicPreset = providers.find(
					(provider) =>
						provider.harness === target.harness &&
						(provider.state === undefined || provider.state === "ready"),
				)?.id;
				const presetId = config
					? chatLaunchPresetId(config)
					: (presetForChatHarness(target.harness) ?? dynamicPreset ?? null);
				const commandId = input.commandId ?? randomUUID();
				const digest = digestSubagentCommand({
					kind: "create",
					workspaceId: input.workspaceId,
					parentSessionId: input.parentSessionId,
					agent: input.agent,
					prompt: input.prompt,
					model: input.model ?? "",
					effort: input.effort ?? "",
					mode: input.mode ?? "",
					title: input.title ?? "",
				});
				assertSameCommand(
					getSubagentCommand(chat.db, commandId),
					"create",
					digest,
				);
				if (input.commandId && !getSubagentCommand(chat.db, commandId)) {
					const legacy = chat.subagents.byCommandId(commandId);
					if (legacy) {
						if (
							legacy.scopeId !== input.workspaceId ||
							legacy.parentSessionId !== input.parentSessionId ||
							legacy.agent !== input.agent
						)
							throw new TRPCError({
								code: "CONFLICT",
								message: "This commandId already created a different subagent.",
							});
						return linkResult(legacy);
					}
				}

				const dispatch = async (): Promise<CreateResult> => {
					let reservation = getSubagentCommand(chat.db, commandId);
					assertSameCommand(reservation, "create", digest);
					if (reservation?.status === "dispatched") {
						const replay = replayResult<CreateResult>(reservation);
						if (replay) return replay;
						const link = reservation.childSessionId
							? chat.subagents.get(reservation.childSessionId)
							: null;
						if (link) return linkResult(link);
					}
					if (
						reservation?.status === "reserved" &&
						reservation.childSessionId
					) {
						const linked = chat.subagents.get(reservation.childSessionId);
						if (linked) {
							const result = linkResult(linked);
							settleSubagentCommand(chat.db, commandId, "dispatched", {
								childSessionId: linked.childSessionId,
								result,
							});
							return result;
						}
						const child = chat.sessions.get(reservation.childSessionId);
						if (child && reservation.parentItemId) {
							if (
								child.scopeId !== input.workspaceId ||
								!hasInitialPrompt(chat, child.sessionId, commandId)
							)
								throw new TRPCError({
									code: "CONFLICT",
									message: `The initial prompt for child ${child.sessionId} is unconfirmed. Ask the workspace owner to review the child in Paradev and recover it before retrying.`,
								});
							const link = chat.subagents.link({
								childSessionId: reservation.childSessionId,
								parentSessionId: input.parentSessionId,
								parentItemId: reservation.parentItemId,
								parentTurnId:
									reservation.parentTurnId ??
									`paradev-subagent-${reservation.parentItemId}`,
								scopeId: input.workspaceId,
								agent: input.agent,
								title: reservation.title ?? titleFor(input.prompt, input.title),
								prompt: input.prompt,
								depth: reservation.depth ?? 1,
								commandId,
							});
							if (!chat.live.get(child.sessionId))
								chat.subagents.stopped(child.sessionId);
							const result = linkResult(link);
							settleSubagentCommand(chat.db, commandId, "dispatched", {
								childSessionId: link.childSessionId,
								result,
							});
							return result;
						}
					}

					const parentMode = sessionMode(
						ctx.db,
						chat,
						input.parentSessionId,
						providers,
					);
					const modeId = resolveChildMode({
						presetId,
						harness: target.harness,
						agentLabel: target.label,
						requestedMode: input.mode,
						parentRank: parentMode?.rank ?? null,
						parentModeId: parentMode?.modeId ?? null,
						parentPresetId: parentMode?.presetId ?? null,
						parentHarness: parentMode?.harness ?? null,
						providers,
					});
					const depth = chat.subagents.depthOf(input.parentSessionId) + 1;
					if (depth > MAX_SUBAGENT_DEPTH)
						throw new TRPCError({
							code: "TOO_MANY_REQUESTS",
							message: `Subagents cannot delegate more than ${MAX_SUBAGENT_DEPTH} levels deep.`,
						});
					if (
						activeSlots(chat, input.workspaceId, input.parentSessionId).count >=
						MAX_ACTIVE_SUBAGENTS_PER_PARENT
					)
						throw new TRPCError({
							code: "TOO_MANY_REQUESTS",
							message: `This session already has ${MAX_ACTIVE_SUBAGENTS_PER_PARENT} subagents running or queued. Wait for one to finish.`,
						});
					const recentCreates = Math.max(
						createsSinceForParent(
							chat.db,
							input.parentSessionId,
							Date.now() - CREATE_WINDOW_MS,
						),
						chat.subagents.createdSince(
							input.parentSessionId,
							Date.now() - CREATE_WINDOW_MS,
						),
					);
					if (recentCreates >= MAX_SUBAGENT_CREATES_PER_MINUTE)
						throw new TRPCError({
							code: "TOO_MANY_REQUESTS",
							message: "This session is creating subagents too quickly.",
						});

					const parentItemId = reservation?.parentItemId ?? randomUUID();
					const childSessionId = reservation?.childSessionId ?? randomUUID();
					const parentTurnId =
						chat.live.get(input.parentSessionId)?.turn?.id ??
						reservation?.parentTurnId ??
						`paradev-subagent-${parentItemId}`;
					const title = titleFor(input.prompt, input.title);
					// No await between the capacity count above and this insert:
					// the reserve is what makes a queued start count.
					if (!reservation) {
						reservation = reserveSubagentCommand(chat.db, {
							commandId,
							kind: "create",
							digest,
							scopeId: input.workspaceId,
							parentSessionId: input.parentSessionId,
							childSessionId,
							parentItemId,
							parentTurnId,
							title,
							depth,
						});
					} else {
						reserveAgainSubagentCommand(chat.db, commandId, {
							childSessionId,
							parentItemId,
							parentTurnId,
							title,
							depth,
						});
					}

					let created: Awaited<ReturnType<typeof createChatSessionInWorkspace>>;
					try {
						created = await createChatSessionInWorkspace(
							ctx,
							{
								workspaceId: input.workspaceId,
								agent: input.agent,
								prompt: input.prompt,
								model: input.model,
								effort: input.effort,
								mode: modeId,
								commandId: scopedCommandId(childSessionId, commandId, "create"),
							},
							{
								sessionId: childSessionId,
								modeSupport: providers.find(
									(provider) =>
										provider.id === presetId &&
										(provider.state === undefined ||
											provider.state === "ready"),
								)?.startModes,
							},
						);
					} catch (error) {
						settleSubagentCommand(chat.db, commandId, "failed");
						throw error;
					}
					try {
						const link = chat.subagents.link({
							childSessionId: created.sessionId,
							parentSessionId: input.parentSessionId,
							parentItemId,
							parentTurnId,
							scopeId: input.workspaceId,
							agent: input.agent,
							title,
							prompt: input.prompt,
							depth,
							commandId,
						});
						const result = linkResult(link);
						settleSubagentCommand(chat.db, commandId, "dispatched", {
							childSessionId: created.sessionId,
							result,
						});
						return result;
					} catch (error) {
						const linked = chat.subagents.get(created.sessionId);
						if (linked) {
							const result = linkResult(linked);
							settleSubagentCommand(chat.db, commandId, "dispatched", {
								childSessionId: created.sessionId,
								result,
							});
							return result;
						}
						await chat.commands
							.closeSession({ sessionId: created.sessionId })
							.catch(() => undefined);
						settleSubagentCommand(chat.db, commandId, "failed");
						throw error;
					}
				};
				return coalesceSubagentCommand(
					chat.db,
					`create:${commandId}`,
					dispatch,
				);
			}),

		list: protectedProcedure
			.input(
				z.object({
					workspaceId: z.string().uuid(),
					parentSessionId: z.string().min(1),
				}),
			)
			.query(({ ctx, input }) => {
				const { chat } = requireChatSession(
					ctx,
					input.workspaceId,
					input.parentSessionId,
				);
				const providers = providersOf(ctx.db);
				return chat.subagents
					.listForParent(input.workspaceId, input.parentSessionId)
					.map((view) => {
						const row = chat.sessions.get(view.childSessionId);
						const live = chat.live.get(view.childSessionId);
						const liveState =
							live && live.state.status !== "dead" ? live.state : null;
						const modelId = liveState?.modelId;
						return {
							...view,
							presetId: row ? presetIdForSession(ctx.db, row, providers) : null,
							agentConfigId: row?.agentConfigId ?? null,
							needsInput: liveState
								? liveState.status === "awaiting_input"
								: row?.status === "awaiting_input",
							archived: row?.closedByUser === true,
							canManage: true,
							...(modelId ? { modelId } : {}),
						};
					});
			}),

		send: protectedProcedure
			.input(
				childInput.extend({
					prompt: z.string().min(1),
					commandId: z.string().min(1).max(200).optional(),
				}),
			)
			.mutation(async ({ ctx, input }) => {
				const { chat, live, link } = requireSubagentChild(
					ctx,
					input.workspaceId,
					input.childSessionId,
				);
				const digest = input.commandId
					? digestSubagentCommand({
							kind: "send",
							workspaceId: input.workspaceId,
							childSessionId: input.childSessionId,
							prompt: input.prompt,
						})
					: null;
				if (input.commandId && digest) {
					const existing = getSubagentCommand(chat.db, input.commandId);
					assertSameCommand(existing, "send", digest);
					if (existing?.status === "dispatched") {
						const replay = replayResult<{
							itemId: string;
							queued: boolean;
							steered: boolean;
						}>(existing);
						if (replay) return { ...replay, deduped: true };
						return { itemId: "", queued: false, steered: false, deduped: true };
					}
					if (existing?.status === "reserved")
						throw new TRPCError({
							code: "CONFLICT",
							message:
								"This send was already reserved and its outcome is not known. Read the subagent before sending again.",
						});
				}
				if (
					!live ||
					chat.live.get(input.childSessionId)?.state.status === "dead"
				)
					throw new TRPCError({
						code: "CONFLICT",
						message: `This subagent is stopped. Ask the workspace owner to open child ${input.childSessionId} from the parent transcript in Paradev, review its recovery options and select Resume. Retry the send once the child is running.`,
					});
				const providers = providersOf(ctx.db);
				requireChildWithinParentCeiling(
					ctx.db,
					chat,
					link.parentSessionId,
					input.childSessionId,
					providers,
				);
				const slots = activeSlots(
					chat,
					input.workspaceId,
					link.parentSessionId,
				);
				const self = slots.views.find(
					(view) => view.childSessionId === input.childSessionId,
				);
				if (
					(!self || !childIsActive(chat, self)) &&
					slots.count >= MAX_ACTIVE_SUBAGENTS_PER_PARENT
				)
					throw new TRPCError({
						code: "TOO_MANY_REQUESTS",
						message: `This session already has ${MAX_ACTIVE_SUBAGENTS_PER_PARENT} subagents running or queued. Wait for one to finish before reactivating this one.`,
					});

				const dispatch = async () => {
					if (input.commandId && digest) {
						const existing = getSubagentCommand(chat.db, input.commandId);
						if (!existing) {
							reserveSubagentCommand(chat.db, {
								commandId: input.commandId,
								kind: "send",
								digest,
								scopeId: input.workspaceId,
								parentSessionId: link.parentSessionId,
								childSessionId: input.childSessionId,
							});
						} else {
							reserveAgainSubagentCommand(chat.db, input.commandId, {});
						}
					}
					try {
						const promptCommandId = input.commandId
							? scopedCommandId(input.childSessionId, input.commandId)
							: randomUUID();
						const result = chat.commands.prompt({
							commandId: promptCommandId,
							sessionId: input.childSessionId,
							clientId: sessionsClientId(promptCommandId),
							content: [{ type: "text", text: input.prompt }],
						});
						const sent = { ...result, steered: false };
						if (input.commandId)
							settleSubagentCommand(chat.db, input.commandId, "dispatched", {
								result: sent,
							});
						return { ...sent, deduped: false };
					} catch (error) {
						if (input.commandId)
							settleSubagentCommand(chat.db, input.commandId, "failed");
						throw error;
					}
				};
				return input.commandId
					? coalesceSubagentCommand(
							chat.db,
							`send:${input.commandId}`,
							dispatch,
						)
					: dispatch();
			}),

		stop: protectedProcedure
			.input(childInput)
			.mutation(async ({ ctx, input }) => {
				const { chat, link } = requireSubagentChild(
					ctx,
					input.workspaceId,
					input.childSessionId,
				);
				const statusOf = () =>
					chat.subagents
						.listForParent(input.workspaceId, link.parentSessionId)
						.find((view) => view.childSessionId === input.childSessionId)
						?.status ?? link.status;
				const liveSession = chat.live.get(input.childSessionId);
				if (!liveSession || liveSession.state.status === "dead") {
					return {
						childSessionId: input.childSessionId,
						stopped: false,
						outcome: "not_running" as const,
						status: statusOf(),
						queuePaused: false,
						queuedCount:
							chat.sessions.get(input.childSessionId)?.queuedCount ?? 0,
					};
				}
				const queue = liveSession.queueState;
				const wasActive =
					liveSession.busy || liveSession.state.status === "starting";
				if (!wasActive) {
					return {
						childSessionId: input.childSessionId,
						stopped: false,
						outcome: (queue.paused && queue.prompts.length > 0
							? "already_paused"
							: "already_idle") as "already_paused" | "already_idle",
						status: statusOf(),
						queuePaused: queue.paused,
						queuedCount: queue.prompts.length,
					};
				}
				liveSession.cancelTurn(liveSession.turn?.id, true);
				if (liveSession.busy && liveSession.turn?.status !== "running")
					cancelOnTurnStart(chat, liveSession);
				const deadline = Date.now() + STOP_WAIT_MS;
				while (
					liveSession.turn?.status === "running" &&
					Date.now() < deadline
				) {
					await new Promise((resolve) => setTimeout(resolve, 5));
				}
				const after = liveSession.queueState;
				const stopped = !liveSession.busy;
				return {
					childSessionId: input.childSessionId,
					stopped,
					outcome: stopped
						? after.prompts.length > 0
							? ("paused_queue" as const)
							: ("canceled_turn" as const)
						: ("cancel_requested" as const),
					status: statusOf(),
					queuePaused: after.paused,
					queuedCount: after.prompts.length,
				};
			}),

		read: protectedProcedure
			.input(
				childInput.extend({
					limit: z.number().int().positive().max(500).default(200),
					before: cursorSchema.optional(),
				}),
			)
			.query(({ ctx, input }) => {
				const { chat } = requireSubagentChild(
					ctx,
					input.workspaceId,
					input.childSessionId,
				);
				return chat.commands.getItems({
					sessionId: input.childSessionId,
					limit: input.limit,
					before: input.before,
				});
			}),

		detach: protectedProcedure
			.input(linkedChildInput)
			.mutation(({ ctx, input }) => {
				const { chat, link } = requireLinkedChild(ctx, input);
				const detached = chat.subagents.detach({
					scopeId: input.workspaceId,
					parentSessionId: input.parentSessionId,
					childSessionId: input.childSessionId,
				});
				if (!detached)
					throw new TRPCError({
						code: "NOT_FOUND",
						message: `Subagent ${input.childSessionId} not found in workspace ${input.workspaceId}.`,
					});
				if (link.commandId) {
					if (!getSubagentCommand(chat.db, link.commandId))
						reserveSubagentCommand(chat.db, {
							commandId: link.commandId,
							kind: "create",
							digest: digestSubagentCommand({
								detached: link.commandId,
								childSessionId: link.childSessionId,
							}),
							scopeId: input.workspaceId,
							parentSessionId: link.parentSessionId,
							childSessionId: link.childSessionId,
							parentItemId: link.parentItemId,
							parentTurnId: link.parentTurnId,
							title: link.title,
							depth: link.depth,
						});
					settleSubagentCommand(chat.db, link.commandId, "dispatched", {
						childSessionId: link.childSessionId,
						result: linkResult(link),
					});
				}
				chat.journal.announce(input.childSessionId);
				chat.journal.announce(input.parentSessionId);
				return {
					...linkResult(link),
					detached: true as const,
				};
			}),

		archive: protectedProcedure
			.input(linkedChildInput)
			.mutation(async ({ ctx, input }) => {
				const { chat, link } = requireLinkedChild(ctx, input);
				const row = chat.sessions.get(input.childSessionId);
				if (row?.closedByUser)
					return {
						childSessionId: input.childSessionId,
						parentSessionId: input.parentSessionId,
						archived: true as const,
					};
				const views = chat.subagents.listForParent(
					input.workspaceId,
					link.parentSessionId,
				);
				const self = views.find(
					(view) => view.childSessionId === input.childSessionId,
				);
				const live = chat.live.get(input.childSessionId);
				const childBusy =
					(self ? childIsActive(chat, self) : false) ||
					(row?.queuedCount ?? 0) > 0 ||
					(live !== null &&
						live.state.status !== "dead" &&
						live.queueState.prompts.length > 0);
				const descendantBusy = subtreeActive(
					chat,
					input.workspaceId,
					input.childSessionId,
				);
				const recoverable =
					chat.commands.getSession({ sessionId: input.childSessionId })
						.recovery !== undefined;
				if (childBusy || descendantBusy || recoverable)
					throw new TRPCError({
						code: "CONFLICT",
						message:
							"This subagent still has work running or waiting to recover. Finish, stop, or recover it before archiving.",
					});
				await chat.commands.closeSession({
					sessionId: input.childSessionId,
					userClosed: true,
				});
				chat.journal.announce(input.childSessionId);
				chat.journal.announce(input.parentSessionId);
				return {
					childSessionId: input.childSessionId,
					parentSessionId: input.parentSessionId,
					archived: true as const,
				};
			}),
	});
}

export const subagentsRouter = createSubagentsRouter();
