import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@superset/ui/button";

/**
 * The chat's provider cannot run on this host right now. The journal above
 * stays readable and prompts stay queued; the only ways forward are the
 * provider coming back or an explicit move to another one.
 */
export function ProviderBlockedNotice({
	label,
	detail,
	signInCommand,
	onRestore,
	others,
	onContinue,
}: {
	label: string;
	detail?: string | undefined;
	signInCommand?: string | undefined;
	onRestore: () => void;
	others: readonly { presetId: string; label: string }[];
	onContinue: (presetId: string) => void;
}) {
	const { t } = useLingui();
	return (
		<div className="flex shrink-0 justify-center px-4 pt-2">
			<output className="flex max-w-xl flex-col items-center gap-2 rounded-md border px-3 py-2 text-center text-muted-foreground text-xs">
				<span>
					<Trans>
						{label} isn't available on this host right now. This chat stays
						readable, and new messages wait until it is back.
					</Trans>
				</span>
				{detail && <span className="text-[11px]">{detail}</span>}
				{signInCommand && (
					<span>
						<Trans>Sign in on that machine with</Trans>{" "}
						<code className="font-mono text-[11px]">{signInCommand}</code>
					</span>
				)}
				<span className="flex flex-wrap items-center justify-center gap-1">
					<Button
						className="h-6 px-2 text-xs"
						onClick={onRestore}
						size="sm"
						variant="ghost"
					>
						<Trans>Restore</Trans>
					</Button>
					{others.map((other) => (
						<Button
							className="h-6 px-2 text-xs"
							key={other.presetId}
							onClick={() => onContinue(other.presetId)}
							size="sm"
							variant="ghost"
						>
							{t({ message: `Continue with ${other.label}` })}
						</Button>
					))}
				</span>
			</output>
		</div>
	);
}
