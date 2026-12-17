import type { ToolCall } from "@superset/chat/protocol";

/** The tool name the host stamps on a cross-provider subagent call. */
export const PARADEV_SUBAGENT_TOOL = "paradev_subagent";

/** One child chat the host linked to a call in its parent, as `subagents.list` reports it. */
export interface LinkedSubagent {
	childSessionId: string;
	parentSessionId: string;
	parentItemId: string;
	title: string;
	/** What the parent asked for; a preset id or a host agent config UUID. */
	agent: string;
	/** The preset the child runs as, when the host says. Never a config UUID. */
	presetId?: string;
	/** The host agent config the child runs under, when the host says. */
	agentConfigId?: string;
	status: string;
	/** The child waits on a person: an approval or a question is pending. */
	needsInput?: boolean;
	/** The child was archived, so the parent no longer lists it. */
	archived?: boolean;
	/** The model the child runs, when the host names it. */
	modelId?: string;
	/** The host accepts archive and detach for this child. */
	canManage?: boolean;
}

/** The preset a linked child opens with; older hosts only name the agent. */
export function linkedPresetId(link: LinkedSubagent): string {
	return link.presetId ?? link.agent;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

const text = (value: unknown): string =>
	typeof value === "string" ? value : "";

/** Keeps one well-formed link; anything else cannot be matched safely. */
export function asLinkedSubagent(value: unknown): LinkedSubagent | null {
	if (!isRecord(value)) return null;
	const childSessionId = text(value.childSessionId);
	const parentSessionId = text(value.parentSessionId);
	const parentItemId = text(value.parentItemId);
	if (!childSessionId || !parentSessionId || !parentItemId) return null;
	const presetId = text(value.presetId);
	const agentConfigId = text(value.agentConfigId);
	const modelId = text(value.modelId);
	return {
		childSessionId,
		parentSessionId,
		parentItemId,
		title: text(value.title),
		agent: text(value.agent),
		...(presetId ? { presetId } : {}),
		...(agentConfigId ? { agentConfigId } : {}),
		status: text(value.status),
		...(value.needsInput === true ? { needsInput: true } : {}),
		...(value.archived === true ? { archived: true } : {}),
		...(modelId ? { modelId } : {}),
		...(value.canManage === true ? { canManage: true } : {}),
	};
}

/** A host call that may have a linked child chat of its own. */
export function isParadevSubagentCall(tool: ToolCall): boolean {
	return tool.toolName === PARADEV_SUBAGENT_TOOL;
}

/**
 * Links by the call id the host journaled (`parentItemId`), never by title
 * or agent. The first well-formed entry wins, so a duplicate cannot move
 * a row to another chat while the reader is looking at it.
 */
export function indexLinkedSubagents(
	list: readonly unknown[] | undefined,
): ReadonlyMap<string, LinkedSubagent> {
	const byParentItemId = new Map<string, LinkedSubagent>();
	for (const entry of list ?? []) {
		const linked = asLinkedSubagent(entry);
		if (!linked || byParentItemId.has(linked.parentItemId)) continue;
		byParentItemId.set(linked.parentItemId, linked);
	}
	return byParentItemId;
}

export type LinkedSubagentTone = "running" | "failed" | "stopped" | "finished";

const RUNNING_STATUSES = new Set([
	"running",
	"in_progress",
	"in-progress",
	"active",
	"pending",
	"queued",
	"starting",
]);
const FAILED_STATUSES = new Set(["failed", "failure", "error", "dead"]);
const STOPPED_STATUSES = new Set([
	"stopped",
	"canceled",
	"cancelled",
	"declined",
]);

/** How a linked child's host status reads; an unknown settled status is finished. */
export function linkedSubagentTone(status: string): LinkedSubagentTone {
	const normalized = status.trim().toLowerCase();
	if (RUNNING_STATUSES.has(normalized)) return "running";
	if (FAILED_STATUSES.has(normalized)) return "failed";
	if (STOPPED_STATUSES.has(normalized)) return "stopped";
	return "finished";
}

export const isLinkedSubagentRunning = (status: string): boolean =>
	linkedSubagentTone(status) === "running";
