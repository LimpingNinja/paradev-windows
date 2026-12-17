import { useLingui } from "@lingui/react/macro";
import type { SessionConfigOption } from "@superset/chat/protocol";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@superset/ui/dropdown-menu";
import { cn } from "@superset/ui/utils";
import { SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { LuCheck, LuChevronDown } from "react-icons/lu";
import {
	MENU_PANEL_CLASS,
	MENU_ROW_CLASS,
	PILL_CHEVRON_CLASS,
	PILL_TRIGGER_CLASS,
} from "renderer/routes/_authenticated/components/AgentComposer/constants";
import { selectedChoiceLabel } from "../../utils/extraConfigOptions";

export type SessionConfigOptionMenuProps = {
	option: SessionConfigOption;
	revision: string;
	disabled?: boolean;
	onSetConfigOption: (configId: string, value: string) => unknown;
};

type Pending = { value: string; revision: string };

export function SessionConfigOptionMenu({
	option,
	revision,
	disabled = false,
	onSetConfigOption,
}: SessionConfigOptionMenuProps) {
	const { t } = useLingui();
	const errorId = useId();
	const [open, setOpen] = useState(false);
	const [pending, setPending] = useState<Pending | null>(null);
	const [error, setError] = useState<string | null>(null);
	const selectedLabel = selectedChoiceLabel(option);
	const pendingLabel = pending
		? (option.options.find((entry) => entry.id === pending.value)?.label ??
			pending.value)
		: undefined;

	useEffect(() => {
		if (!pending) return;
		if (option.currentValue === pending.value) {
			setPending(null);
			return;
		}
		if (revision !== pending.revision) {
			setPending(null);
			setError(t({ message: "That setting was not applied" }));
		}
	}, [pending, option.currentValue, revision, t]);

	const pick = (value: string) => {
		if (disabled || pending) return;
		setOpen(false);
		if (value === option.currentValue) return;
		setError(null);
		setPending({ value, revision });
		void (async () => {
			try {
				const result = await onSetConfigOption(option.id, value);
				if (result === false) throw new Error("refused");
			} catch {
				setPending((current) => (current?.value === value ? null : current));
				setError(t({ message: "Couldn't update that setting" }));
			}
		})();
	};

	return (
		<span className="flex min-w-0 items-center gap-1">
			<DropdownMenu onOpenChange={setOpen} open={open}>
				<DropdownMenuTrigger asChild>
					<button
						aria-busy={pending ? true : undefined}
						aria-describedby={error ? errorId : undefined}
						aria-label={`${option.label}: ${pending ? (pendingLabel ?? "") : (selectedLabel ?? t({ message: "Not set" }))}`}
						className={cn(PILL_TRIGGER_CLASS, "group")}
						data-config-id={option.id}
						data-pending-value={pending?.value}
						disabled={disabled}
						title={option.label}
						type="button"
					>
						<SlidersHorizontal
							aria-hidden="true"
							className="size-3.5 shrink-0 text-muted-foreground"
						/>
						<span className="truncate" data-footer-label>
							{option.label}
						</span>
						<span
							className={cn(
								"shrink-0 text-muted-foreground",
								pending && "opacity-70",
							)}
						>
							{pending
								? (pendingLabel ?? pending.value)
								: (selectedLabel ?? t({ message: "Not set" }))}
						</span>
						<LuChevronDown className={PILL_CHEVRON_CLASS} />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent
					align="end"
					aria-label={option.label}
					className={cn(MENU_PANEL_CLASS, "w-[220px] p-1")}
					side="top"
				>
					{option.options.map((entry) => {
						const selected = entry.id === option.currentValue;
						return (
							<DropdownMenuItem
								aria-current={selected ? "true" : undefined}
								className={MENU_ROW_CLASS}
								disabled={disabled || pending !== null}
								key={entry.id}
								onSelect={() => pick(entry.id)}
								title={entry.description}
							>
								<span className="flex min-w-0 flex-1 flex-col">
									<span className="truncate">{entry.label}</span>
									{entry.description ? (
										<span className="truncate text-muted-foreground text-xs">
											{entry.description}
										</span>
									) : null}
								</span>
								{selected ? (
									<LuCheck aria-hidden="true" className="size-3.5 shrink-0" />
								) : null}
							</DropdownMenuItem>
						);
					})}
				</DropdownMenuContent>
			</DropdownMenu>
			{error ? (
				<span
					className="max-w-36 truncate text-destructive text-xs"
					id={errorId}
					role="alert"
					title={error}
				>
					{error}
				</span>
			) : null}
		</span>
	);
}
