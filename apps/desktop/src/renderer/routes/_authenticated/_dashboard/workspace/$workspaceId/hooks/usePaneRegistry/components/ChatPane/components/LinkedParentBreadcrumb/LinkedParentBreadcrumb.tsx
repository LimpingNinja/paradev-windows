import { useLingui } from "@lingui/react/macro";
import { ArrowLeft, ChevronRight } from "lucide-react";

/** Where a linked child chat came from, with the way back to its parent. */
export function LinkedParentBreadcrumb({
	parentTitle,
	childTitle,
	onBack,
}: {
	parentTitle: string;
	childTitle: string;
	onBack: () => void;
}) {
	const { t } = useLingui();
	const parent = parentTitle || t({ message: "Parent chat" });
	const child = childTitle || t({ message: "Subagent chat" });
	return (
		<nav
			aria-label={t({ message: "Breadcrumb" })}
			className="flex shrink-0 items-center gap-1 border-b px-3 py-1.5 text-xs"
		>
			<button
				className="flex min-w-0 shrink items-center gap-1 rounded-sm px-1 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				onClick={onBack}
				title={t({ message: `Back to ${parent}` })}
				type="button"
			>
				<ArrowLeft className="size-3 shrink-0" />
				<span className="truncate">{parent}</span>
			</button>
			<ChevronRight className="size-3 shrink-0 text-foreground/30" />
			<span aria-current="page" className="min-w-0 truncate font-medium">
				{child}
			</span>
		</nav>
	);
}
