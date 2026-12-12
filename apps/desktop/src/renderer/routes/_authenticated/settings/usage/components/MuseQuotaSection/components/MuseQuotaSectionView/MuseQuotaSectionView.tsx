import { Trans } from "@lingui/react/macro";
import {
	getPresetIcon,
	useIsDarkTheme,
} from "renderer/assets/app-icons/preset-icons";
import { QuotaWindowRow } from "renderer/components/QuotaWindowRow";
import type { MuseUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";

const QUOTA_LABEL = "Muse Code";
export function MuseQuotaSectionView({
	accounts,
}: {
	accounts: MuseUsageAccount[];
}) {
	const isDark = useIsDarkTheme();
	if (accounts.length === 0) return null;
	const icon = getPresetIcon("muse", isDark);
	return (
		<section className="space-y-2">
			<div className="flex items-center gap-1.5">
				{icon && <img src={icon} alt="" className="size-3.5" />}
				<span className="text-xs font-medium">{QUOTA_LABEL}</span>
			</div>
			<div className="grid gap-2 md:grid-cols-2">
				{accounts.map((account) => (
					<div
						key={account.accountKey}
						className="h-full rounded-lg border bg-card/40 p-2.5"
					>
						<div className="flex items-baseline gap-1.5">
							<span className="truncate text-xs font-medium">
								{QUOTA_LABEL}
							</span>
							{account.plan && (
								<span className="rounded bg-muted px-1 text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
									{account.plan}
								</span>
							)}
							<span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
								{account.sourceLabel}
							</span>
						</div>
						{account.status === "ok" ? (
							<div className="mt-2 flex flex-col gap-1.5">
								{account.windows.map((window) => (
									<QuotaWindowRow key={window.id} window={window} />
								))}
							</div>
						) : (
							<div className="mt-1.5 text-[11px] text-muted-foreground">
								{account.statusDetail ?? <Trans>Usage unavailable.</Trans>}
							</div>
						)}
					</div>
				))}
			</div>
		</section>
	);
}
