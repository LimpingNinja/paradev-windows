import type { SessionSnapshot } from "@superset/chat/core";
import type { ApprovalRequest, BackgroundTask } from "@superset/chat/protocol";
import { cn } from "@superset/ui/utils";
import { useMemo } from "react";
import { collectSessionWork } from "../../../../../../../../utils/collectAgentWork";
import {
	CHAT_COLUMN_CLASSNAME,
	CHAT_GUTTER_CLASSNAME,
} from "../../../../constants";
import type { LinkedSubagent } from "../../../../utils/linkedSubagents";
import { buildSubagentRows, type SubagentRow } from "../../utils/subagentRows";
import { LiveChangesPill } from "./components/LiveChangesPill";
import { RunningTasksChip } from "./components/RunningTasksChip";
import { SubagentsChip } from "./components/SubagentsChip";

export function ComposerChips({
	backgroundTasks,
	items,
	approvals,
	linkedSubagents,
	sessionId,
	terminalId,
	liveRefreshKey,
	runningTurnId,
	onOpenSubagent,
	onStopTask,
	onMoveToBackground,
	onOpenLinkedSubagent,
	onOpenLinkedSubagentTab,
	onArchiveLinkedSubagent,
	onDetachLinkedSubagent,
	onStopLinkedSubagent,
}: {
	backgroundTasks: readonly BackgroundTask[] | undefined;
	/** The session's items, so native children stay listed after their turn. */
	items?: SessionSnapshot["items"] | undefined;
	approvals?: readonly ApprovalRequest[] | undefined;
	linkedSubagents?: readonly LinkedSubagent[] | undefined;
	sessionId: string;
	terminalId: string | undefined;
	liveRefreshKey: number;
	runningTurnId: string | null;
	onOpenSubagent: (itemId: string) => void;
	onStopTask: (taskId: string) => Promise<void>;
	onMoveToBackground: (taskId: string) => void;
	onOpenLinkedSubagent?: ((child: LinkedSubagent) => void) | undefined;
	onOpenLinkedSubagentTab?:
		| ((child: LinkedSubagent, detached?: boolean) => void)
		| undefined;
	onArchiveLinkedSubagent?:
		| ((child: LinkedSubagent) => Promise<boolean>)
		| undefined;
	onDetachLinkedSubagent?:
		| ((child: LinkedSubagent) => Promise<boolean>)
		| undefined;
	onStopLinkedSubagent?:
		| ((child: LinkedSubagent) => Promise<boolean>)
		| undefined;
}) {
	const shells = useMemo(
		() =>
			collectSessionWork(backgroundTasks, {
				terminalId: terminalId ?? "",
				sessionId,
			}).filter((item) => item.kind === "shell"),
		[backgroundTasks, sessionId, terminalId],
	);
	const subagents = useMemo(
		() =>
			buildSubagentRows({
				items,
				backgroundTasks,
				linked: linkedSubagents,
				approvals,
			}),
		[items, backgroundTasks, linkedSubagents, approvals],
	);
	const openRow = (row: SubagentRow) => {
		if (row.kind === "native") onOpenSubagent(row.itemId);
		else onOpenLinkedSubagent?.(row.child);
	};
	const openInTab = onOpenLinkedSubagentTab
		? (row: SubagentRow) => {
				if (row.kind === "linked") onOpenLinkedSubagentTab(row.child);
			}
		: undefined;
	const archiveLinked = onArchiveLinkedSubagent
		? (row: SubagentRow) =>
				row.kind === "linked"
					? onArchiveLinkedSubagent(row.child)
					: Promise.resolve(false)
		: undefined;
	const detachLinked = onDetachLinkedSubagent
		? (row: SubagentRow) =>
				row.kind === "linked"
					? onDetachLinkedSubagent(row.child)
					: Promise.resolve(false)
		: undefined;
	const stopLinked = onStopLinkedSubagent
		? (row: SubagentRow) =>
				row.kind === "linked"
					? onStopLinkedSubagent(row.child)
					: Promise.resolve(false)
		: undefined;
	return (
		<div className="relative z-10 h-0">
			<div
				className={cn(
					CHAT_GUTTER_CLASSNAME,
					"pointer-events-none absolute inset-x-0 bottom-0",
				)}
			>
				<div className={cn(CHAT_COLUMN_CLASSNAME, "@container")}>
					<div className="mb-1.5 flex max-w-full gap-1.5 empty:hidden [&>*]:pointer-events-auto">
						{runningTurnId && (
							<LiveChangesPill
								refreshKey={liveRefreshKey}
								turnId={runningTurnId}
							/>
						)}
						{subagents.length > 0 && (
							<SubagentsChip
								onArchiveLinked={archiveLinked}
								onDetachLinked={detachLinked}
								onStopLinked={stopLinked}
								onMoveToBackground={onMoveToBackground}
								onOpen={openRow}
								onOpenInTab={openInTab}
								onStop={onStopTask}
								rows={subagents}
							/>
						)}
						{shells.length > 0 && (
							<RunningTasksChip
								kind="shell"
								onMoveToBackground={onMoveToBackground}
								onStop={onStopTask}
								work={shells}
							/>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
