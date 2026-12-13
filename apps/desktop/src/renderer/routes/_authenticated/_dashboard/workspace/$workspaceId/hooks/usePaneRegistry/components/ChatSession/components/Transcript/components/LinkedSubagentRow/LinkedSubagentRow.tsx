import { useLingui } from "@lingui/react/macro";
import type { ToolCall } from "@superset/chat/protocol";
import { ShimmerLabel } from "@superset/ui/ai-elements/shimmer-label";
import { cn } from "@superset/ui/utils";
import { Bot, ChevronRight } from "lucide-react";
import {
	type LinkedSubagent,
	linkedPresetId,
	linkedSubagentTone,
} from "../../../../utils/linkedSubagents";

const LABEL_SWEEP_SECONDS = 1.6;

/**
 * One delegation call whose work lives in its own chat. The row opens that
 * chat; its transcript streams there, not nested in this one.
 */
export function LinkedSubagentRow({
	item,
	linked,
	onOpen,
}: {
	item: ToolCall;
	linked: LinkedSubagent;
	onOpen: () => void;
}) {
	const { t } = useLingui();
	const name = linked.title || item.title || t({ message: "Subagent" });
	const agentLabel = linkedPresetId(linked);
	const tone = linkedSubagentTone(linked.status);
	const running = tone === "running";
	const label = running
		? t({ message: `${name} started working` })
		: tone === "failed"
			? t({ message: `${name} failed` })
			: tone === "stopped"
				? t({ message: `${name} stopped` })
				: t({ message: `${name} finished` });
	return (
		<div className="flex min-w-0 max-w-full items-center gap-2">
			<button
				aria-label={t({ message: `Open ${name}` })}
				className={cn(
					"group/linked flex min-w-0 items-center gap-1.5 rounded py-1 text-left font-sans text-sm transition-colors duration-200 hover:text-foreground/80 focus-visible:outline-2 focus-visible:outline-ring",
					tone === "failed" ? "text-destructive/80" : "text-foreground/50",
				)}
				data-find-item={item.id}
				onClick={onOpen}
				type="button"
			>
				<Bot className="size-3.5 shrink-0 text-muted-foreground" />
				<span className="min-w-0 truncate">
					<ShimmerLabel
						className="font-normal"
						duration={LABEL_SWEEP_SECONDS}
						isShimmering={running}
					>
						{label}
					</ShimmerLabel>
				</span>
				{agentLabel && (
					<span className="shrink-0 truncate text-muted-foreground text-xs">
						{agentLabel}
					</span>
				)}
				<ChevronRight className="size-3.5 shrink-0 text-foreground/45 transition group-hover/linked:text-foreground/70" />
			</button>
		</div>
	);
}
