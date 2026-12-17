import {
	isSubagentCall,
	type SessionSnapshot,
	subagentAncestors,
	subagentOutcome,
} from "@superset/chat/core";
import type {
	ApprovalRequest,
	BackgroundTask,
	ToolCall,
} from "@superset/chat/protocol";
import {
	isParadevSubagentCall,
	type LinkedSubagent,
	linkedPresetId,
	linkedSubagentTone,
} from "../../../../utils/linkedSubagents";

export type SubagentRowStatus =
	| "needs_input"
	| "running"
	| "failed"
	| "stopped"
	| "finished";

export interface NativeSubagentRow {
	kind: "native";
	key: string;
	itemId: string;
	name: string;
	detail?: string;
	status: SubagentRowStatus;
	startedAtMs?: number;
	canStop: boolean;
	canBackground: boolean;
	nested: number;
}

export interface LinkedSubagentRow {
	kind: "linked";
	key: string;
	child: LinkedSubagent;
	name: string;
	model?: string;
	status: SubagentRowStatus;
	startedAtMs?: number;
}

export type SubagentRow = NativeSubagentRow | LinkedSubagentRow;

const STATUS_RANK: Record<SubagentRowStatus, number> = {
	needs_input: 0,
	running: 1,
	failed: 2,
	stopped: 3,
	finished: 4,
};

/** A row `Archive finished` may clear: settled, and not waiting on a person. */
export function isFinishedSubagentRow(row: SubagentRow): boolean {
	return (
		row.status === "finished" ||
		row.status === "failed" ||
		row.status === "stopped"
	);
}

/** The pill's grouped counts; a settled fan-out earns no segment. */
export function summarizeSubagentRows(
	rows: readonly SubagentRow[],
): { status: "needs_input" | "running" | "failed"; count: number }[] {
	return (["needs_input", "running", "failed"] as const).flatMap((status) => {
		const count = rows.filter((row) => row.status === status).length;
		return count > 0 ? [{ status, count }] : [];
	});
}

const isRunningTask = (task: BackgroundTask): boolean =>
	task.subagentStatus === undefined || task.subagentStatus === "running";

/** The direct subagent a nested call belongs to, or the call itself. */
function directCall(items: SessionSnapshot["items"], call: ToolCall): ToolCall {
	let top = call;
	for (const ancestor of subagentAncestors(items, call.parentItemId)) {
		top = ancestor;
	}
	return top;
}

function needsInputItemIds(
	items: SessionSnapshot["items"],
	approvals: readonly ApprovalRequest[],
): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const approval of approvals) {
		for (const ancestor of subagentAncestors(items, approval.parentItemId)) {
			ids.add(directCall(items, ancestor).id);
			break;
		}
	}
	return ids;
}

/**
 * Every direct child of this session, native and linked, across all turns.
 * A `paradev_subagent` call is never a native row — linked, archived,
 * detached or unlinked, it appears only as its linked child, once.
 */
export function buildSubagentRows({
	items,
	backgroundTasks,
	linked,
	approvals,
}: {
	items: SessionSnapshot["items"] | undefined;
	backgroundTasks: readonly BackgroundTask[] | undefined;
	linked: readonly LinkedSubagent[] | undefined;
	approvals: readonly ApprovalRequest[] | undefined;
}): SubagentRow[] {
	const tasks = new Map(
		(backgroundTasks ?? [])
			.filter((task) => task.kind === "subagent")
			.map((task) => [task.id, task]),
	);
	const linkedChildren: LinkedSubagent[] = [];
	const seenChildren = new Set<string>();
	for (const child of linked ?? []) {
		if (child.archived === true || seenChildren.has(child.childSessionId)) {
			continue;
		}
		seenChildren.add(child.childSessionId);
		linkedChildren.push(child);
	}
	const linkedItemIds = new Set(
		linkedChildren.map((child) => child.parentItemId),
	);
	const waiting = items
		? needsInputItemIds(items, approvals ?? [])
		: new Set<string>();

	const rows: SubagentRow[] = [];
	const seenNative = new Set<string>();
	if (items) {
		const nested = new Map<string, number>();
		const direct: ToolCall[] = [];
		for (const { item } of items.values()) {
			if (!isSubagentCall(item) || seenNative.has(item.id)) continue;
			seenNative.add(item.id);
			if (isParadevSubagentCall(item)) continue;
			const top = directCall(items, item);
			if (top === item) direct.push(item);
			else nested.set(top.id, (nested.get(top.id) ?? 0) + 1);
		}
		for (const call of direct) {
			if (linkedItemIds.has(call.id)) continue;
			const task = tasks.get(call.id);
			const outcome = subagentOutcome(call);
			rows.push({
				kind: "native",
				key: `native:${call.id}`,
				itemId: call.id,
				name: call.title || task?.name || "",
				...(task?.detail ? { detail: task.detail } : {}),
				status: waiting.has(call.id)
					? "needs_input"
					: task && isRunningTask(task)
						? "running"
						: outcome,
				startedAtMs: task?.startedAtMs ?? call.startedAtMs,
				canStop: task ? task.canStop : call.canStop === true,
				canBackground: task
					? task.canBackground === true
					: call.canBackground === true,
				nested: nested.get(call.id) ?? 0,
			});
		}
	}
	for (const task of tasks.values()) {
		if (seenNative.has(task.id) || !isRunningTask(task)) continue;
		seenNative.add(task.id);
		if (linkedItemIds.has(task.id)) continue;
		rows.push({
			kind: "native",
			key: `native:${task.id}`,
			itemId: task.id,
			name: task.name,
			...(task.detail ? { detail: task.detail } : {}),
			status: "running",
			startedAtMs: task.startedAtMs,
			canStop: task.canStop,
			canBackground: task.canBackground === true,
			nested: 0,
		});
	}
	for (const child of linkedChildren) {
		const parent = items?.get(child.parentItemId)?.item;
		const parentCall = isSubagentCall(parent) ? parent : undefined;
		const model = child.modelId ?? linkedPresetId(child);
		rows.push({
			kind: "linked",
			key: `linked:${child.childSessionId}`,
			child,
			name: child.title || parentCall?.title || "",
			...(model ? { model } : {}),
			status:
				child.needsInput === true
					? "needs_input"
					: linkedSubagentTone(child.status),
			...(parentCall ? { startedAtMs: parentCall.startedAtMs } : {}),
		});
	}
	rows.sort(
		(left, right) =>
			STATUS_RANK[left.status] - STATUS_RANK[right.status] ||
			(left.startedAtMs ?? Number.MAX_SAFE_INTEGER) -
				(right.startedAtMs ?? Number.MAX_SAFE_INTEGER) ||
			left.key.localeCompare(right.key),
	);
	return rows;
}
