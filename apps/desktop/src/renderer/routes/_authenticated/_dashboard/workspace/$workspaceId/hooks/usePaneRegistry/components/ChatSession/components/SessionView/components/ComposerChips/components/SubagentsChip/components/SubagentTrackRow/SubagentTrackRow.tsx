import { Trans, useLingui } from "@lingui/react/macro";
import { formatAge } from "@superset/i18n/format";
import { cn } from "@superset/ui/utils";
import { Archive, Square, SquareArrowOutUpRight, Unlink } from "lucide-react";
import {
	isFinishedSubagentRow,
	type SubagentRow,
} from "../../../../../../utils/subagentRows";
import { RowActionButton } from "../RowActionButton";

const DOT_CLASSNAME: Record<SubagentRow["status"], string> = {
	needs_input: "bg-amber-500",
	running: "bg-sky-500",
	failed: "bg-destructive",
	stopped: "bg-muted-foreground/60",
	finished: "bg-emerald-500",
};

export function SubagentTrackRow({
	row,
	now,
	pending,
	onOpen,
	onStop,
	onStopLinked,
	onMoveToBackground,
	onOpenInTab,
	onArchive,
	onDetach,
}: {
	row: SubagentRow;
	now: number;
	pending: boolean;
	onOpen: (row: SubagentRow) => void;
	onStop: (row: SubagentRow) => void;
	onStopLinked?: ((row: SubagentRow) => void) | undefined;
	onMoveToBackground: (row: SubagentRow) => void;
	onOpenInTab?: ((row: SubagentRow) => void) | undefined;
	onArchive?: ((row: SubagentRow) => void) | undefined;
	onDetach?: ((row: SubagentRow) => void) | undefined;
}) {
	const { t } = useLingui();
	const name = row.name || t({ message: "Subagent" });
	const finished = isFinishedSubagentRow(row);
	const statusWord =
		row.status === "finished"
			? t({ message: "Finished" })
			: row.status === "failed"
				? t({ message: "Failed" })
				: row.status === "stopped"
					? t({ message: "Stopped" })
					: undefined;
	const detail =
		row.kind === "linked" ? row.model : finished ? undefined : row.detail;
	const subtitle = [detail, statusWord].filter(Boolean).join(" · ");
	const canArchive =
		onArchive !== undefined &&
		finished &&
		(row.kind === "native" || row.child.canManage === true);
	const canDetach =
		onDetach !== undefined &&
		row.kind === "linked" &&
		row.child.canManage === true;
	const canStopLinked =
		onStopLinked !== undefined &&
		row.kind === "linked" &&
		(row.status === "running" || row.status === "needs_input");
	return (
		<div
			className={cn(
				"group flex min-h-9 items-center gap-1 rounded-sm py-1 pr-1 pl-2 text-xs transition-colors hover:bg-accent",
				pending && "opacity-50",
			)}
		>
			<button
				aria-label={t({ message: `Open ${name}` })}
				className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
				title={name}
				onClick={() => onOpen(row)}
				type="button"
			>
				<span
					aria-hidden="true"
					className={cn(
						"size-1.5 shrink-0 rounded-full",
						DOT_CLASSNAME[row.status],
					)}
				/>
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="flex min-w-0 items-center gap-1.5">
						<span className="min-w-0 truncate text-foreground">{name}</span>
						{row.kind === "native" && row.nested > 0 && (
							<span className="shrink-0 rounded-full bg-muted-foreground/10 px-1.5 text-[10px] text-muted-foreground tabular-nums leading-4">
								+{row.nested}
							</span>
						)}
						{row.status === "needs_input" && (
							<span className="max-w-[54%] shrink-0 truncate rounded-full bg-amber-500/15 px-1.5 font-medium text-[10px] text-amber-600 leading-4 dark:text-amber-400">
								<Trans>Needs input</Trans>
							</span>
						)}
					</span>
					{subtitle && (
						<span className="min-w-0 truncate text-[11px] text-muted-foreground/70">
							{subtitle}
						</span>
					)}
				</span>
				{row.startedAtMs !== undefined && !finished && (
					<span className="shrink-0 text-[11px] text-muted-foreground/70 tabular-nums group-hover:hidden group-focus-within:hidden [@media(hover:none)]:hidden">
						{formatAge(row.startedAtMs, now)}
					</span>
				)}
			</button>
			<div className="hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex [@media(hover:none)]:flex">
				{row.kind === "native" && row.canBackground && !finished && (
					<button
						aria-label={t({ message: `Move ${name} to background` })}
						className="flex h-6 shrink-0 items-center justify-center rounded-sm px-1.5 text-[11px] text-muted-foreground outline-none transition-colors hover:bg-background hover:text-foreground focus-visible:bg-background disabled:pointer-events-none"
						disabled={pending}
						onClick={() => onMoveToBackground(row)}
						type="button"
					>
						<Trans>Move to background</Trans>
					</button>
				)}
				{row.kind === "native" && row.canStop && !finished && (
					<RowActionButton
						disabled={pending}
						label={t({ message: `Stop ${name}` })}
						onClick={() => onStop(row)}
						tooltip={<Trans>Stop</Trans>}
					>
						<Square className="size-2.5 fill-current" />
					</RowActionButton>
				)}
				{canStopLinked && (
					<RowActionButton
						disabled={pending}
						label={t({ message: `Stop ${name}` })}
						onClick={() => onStopLinked?.(row)}
						tooltip={<Trans>Stop</Trans>}
					>
						<Square className="size-2.5 fill-current" />
					</RowActionButton>
				)}
				{row.kind === "linked" && onOpenInTab && (
					<RowActionButton
						disabled={pending}
						label={t({ message: `Open ${name} in a tab` })}
						onClick={() => onOpenInTab(row)}
						tooltip={<Trans>Open in tab</Trans>}
					>
						<SquareArrowOutUpRight className="size-3.5" />
					</RowActionButton>
				)}
				{canDetach && (
					<RowActionButton
						disabled={pending}
						label={t({ message: `Detach ${name}` })}
						onClick={() => onDetach(row)}
						tooltip={<Trans>Detach</Trans>}
					>
						<Unlink className="size-3.5" />
					</RowActionButton>
				)}
				{canArchive && (
					<RowActionButton
						disabled={pending}
						label={t({ message: `Archive ${name}` })}
						onClick={() => onArchive(row)}
						tooltip={<Trans>Archive</Trans>}
					>
						<Archive className="size-3.5" />
					</RowActionButton>
				)}
			</div>
		</div>
	);
}
