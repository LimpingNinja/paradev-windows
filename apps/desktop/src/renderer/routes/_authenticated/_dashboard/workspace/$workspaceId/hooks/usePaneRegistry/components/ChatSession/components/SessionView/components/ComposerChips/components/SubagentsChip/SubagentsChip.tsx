import { Trans, useLingui } from "@lingui/react/macro";
import { formatNumber } from "@superset/i18n/format";
import { Popover, PopoverContent, PopoverTrigger } from "@superset/ui/popover";
import { cn } from "@superset/ui/utils";
import { Archive, Bot } from "lucide-react";
import { useMemo, useState } from "react";
import { useNow } from "renderer/hooks/useNow";
import {
	isFinishedSubagentRow,
	type SubagentRow,
	summarizeSubagentRows,
} from "../../../../utils/subagentRows";
import { COMPOSER_CHIP_CLASSNAME } from "../../constants";
import { SubagentTrackRow } from "./components/SubagentTrackRow";

const SEGMENT_DOT: Record<string, string> = {
	needs_input: "bg-amber-500",
	running: "bg-sky-500",
	failed: "bg-destructive",
};

export function SubagentsChip({
	rows,
	onOpen,
	onStop,
	onMoveToBackground,
	onOpenInTab,
	onArchiveLinked,
	onDetachLinked,
	onStopLinked,
}: {
	rows: readonly SubagentRow[];
	onOpen: (row: SubagentRow) => void;
	onStop: (taskId: string) => Promise<void>;
	onMoveToBackground: (taskId: string) => void;
	onOpenInTab?: ((row: SubagentRow) => void) | undefined;
	onArchiveLinked?: ((row: SubagentRow) => Promise<boolean>) | undefined;
	onDetachLinked?: ((row: SubagentRow) => Promise<boolean>) | undefined;
	onStopLinked?: ((row: SubagentRow) => Promise<boolean>) | undefined;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
	const [archivingFinished, setArchivingFinished] = useState(false);
	const now = useNow().getTime();

	const visible = useMemo(
		() => rows.filter((row) => !dismissed.has(row.key)),
		[rows, dismissed],
	);
	const segments = useMemo(() => summarizeSubagentRows(visible), [visible]);
	const finishedCount = visible.filter(
		(row) =>
			isFinishedSubagentRow(row) &&
			(row.kind === "native" || row.child.canManage === true),
	).length;
	const needsInput = segments.find(
		(segment) => segment.status === "needs_input",
	);
	const segmentLabel = (status: string, count: number): string =>
		status === "needs_input"
			? t({ message: `Needs input ${count}` })
			: status === "running"
				? t({ message: `Running ${count}` })
				: t({ message: `Failed ${count}` });
	const summary = segments
		.map((segment) => segmentLabel(segment.status, segment.count))
		.join(", ");
	const total = t({ message: `Subagents · ${visible.length}` });
	const label = summary ? `${total}: ${summary}` : total;

	if (visible.length === 0 && !archivingFinished) return null;

	const markPending = (key: string, on: boolean) =>
		setPending((ids) => {
			const next = new Set(ids);
			if (on) next.add(key);
			else next.delete(key);
			return next;
		});
	const dismiss = (keys: readonly string[]) =>
		setDismissed((ids) => new Set([...ids, ...keys]));
	const openRow = (row: SubagentRow) => {
		setOpen(false);
		onOpen(row);
	};
	const openInTab = onOpenInTab
		? (row: SubagentRow) => {
				setOpen(false);
				onOpenInTab(row);
			}
		: undefined;
	const stopRow = (row: SubagentRow) => {
		if (row.kind !== "native" || pending.has(row.key)) return;
		markPending(row.key, true);
		void onStop(row.itemId).finally(() => markPending(row.key, false));
	};
	const stopLinkedRow = onStopLinked
		? (row: SubagentRow) => {
				if (pending.has(row.key)) return;
				markPending(row.key, true);
				void onStopLinked(row).finally(() => markPending(row.key, false));
			}
		: undefined;
	const archiveRow = async (row: SubagentRow): Promise<boolean> => {
		if (pending.has(row.key)) return false;
		if (row.kind === "native") {
			dismiss([row.key]);
			return true;
		}
		if (!onArchiveLinked) return false;
		markPending(row.key, true);
		try {
			const done = await onArchiveLinked(row);
			if (done) dismiss([row.key]);
			return done;
		} finally {
			markPending(row.key, false);
		}
	};
	const detachRow = async (row: SubagentRow) => {
		if (!onDetachLinked || pending.has(row.key)) return;
		markPending(row.key, true);
		try {
			if (await onDetachLinked(row)) setOpen(false);
		} finally {
			markPending(row.key, false);
		}
	};
	const archiveFinished = async () => {
		if (archivingFinished) return;
		setArchivingFinished(true);
		try {
			for (const row of visible.filter(isFinishedSubagentRow)) {
				if (row.kind === "linked" && row.child.canManage !== true) continue;
				await archiveRow(row);
			}
		} finally {
			setArchivingFinished(false);
		}
	};

	return (
		<Popover onOpenChange={setOpen} open={open}>
			<PopoverTrigger asChild>
				<button
					aria-label={label}
					className={cn(
						COMPOSER_CHIP_CLASSNAME,
						needsInput &&
							"text-amber-600 ring-amber-500/40 dark:text-amber-400",
					)}
					title={label}
					type="button"
				>
					<Bot aria-hidden="true" className="size-3.5 shrink-0" />
					{segments.length === 0 ? (
						<>
							<span className="hidden truncate @[28rem]:inline">{total}</span>
							<span aria-hidden="true" className="tabular-nums @[28rem]:hidden">
								{formatNumber(visible.length)}
							</span>
						</>
					) : (
						<span className="flex min-w-0 items-center gap-2 overflow-hidden">
							<span className="hidden shrink-0 font-medium @[28rem]:inline">
								{total}
							</span>
							{segments.map((segment) => (
								<span
									className="flex shrink-0 items-center gap-1"
									key={segment.status}
								>
									<span
										aria-hidden="true"
										className={cn(
											"size-1.5 rounded-full",
											SEGMENT_DOT[segment.status],
										)}
									/>
									<span className="hidden truncate @[40rem]:inline">
										{segmentLabel(segment.status, segment.count)}
									</span>
									<span
										aria-hidden="true"
										className="tabular-nums @[40rem]:hidden"
									>
										{formatNumber(segment.count)}
									</span>
								</span>
							))}
						</span>
					)}
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				aria-label={t({ message: "Subagents" })}
				className="flex max-h-[var(--radix-popover-content-available-height)] w-[22rem] max-w-[calc(100vw-1rem)] flex-col gap-1 p-1"
				collisionPadding={8}
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					if (event.currentTarget instanceof HTMLElement)
						event.currentTarget.focus();
				}}
				side="top"
			>
				<div className="flex min-h-8 shrink-0 items-center justify-between gap-1 border-border/60 border-b pb-1 pl-2">
					<span className="truncate font-medium text-foreground text-xs">
						{total}
					</span>
					{finishedCount > 0 && (
						<button
							className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-sm px-2 text-left text-muted-foreground text-xs outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
							disabled={archivingFinished}
							onClick={() => void archiveFinished()}
							type="button"
						>
							<Archive className="size-3.5 shrink-0" />
							<span className="truncate">
								<Trans>Archive finished</Trans>
							</span>
						</button>
					)}
				</div>
				<div className="min-h-0 max-h-80 overflow-y-auto">
					{visible.map((row) => (
						<SubagentTrackRow
							key={row.key}
							now={now}
							onArchive={(item) => void archiveRow(item)}
							onDetach={(item) => void detachRow(item)}
							onMoveToBackground={(item) => {
								if (item.kind === "native") onMoveToBackground(item.itemId);
							}}
							onOpen={openRow}
							onOpenInTab={openInTab}
							onStop={stopRow}
							onStopLinked={stopLinkedRow}
							pending={pending.has(row.key)}
							row={row}
						/>
					))}
				</div>
			</PopoverContent>
		</Popover>
	);
}
