import { Trans } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import {
	getPresetIcon,
	useIsDarkTheme,
} from "renderer/assets/app-icons/preset-icons";
import { QuotaWindowRow } from "renderer/components/QuotaWindowRow";
import type { CliUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import {
	type CliQuotaProvider,
	cliQuotaProvider,
} from "renderer/utils/usage/cliQuotaProviders";
import { quotaAgentLabel } from "renderer/utils/usage/quotaAgentLabels";

export function LocalQuotaSectionView({
	account,
	quotaProviders,
	focused,
	hideEmails,
}: {
	account: CliUsageAccount;
	quotaProviders?: readonly CliQuotaProvider[];
	focused?: boolean;
	hideEmails?: boolean;
}) {
	const provider = quotaProviders
		? cliQuotaProvider(account.agent, quotaProviders)
		: cliQuotaProvider(account.agent);
	const icon = getPresetIcon(account.agent, useIsDarkTheme());
	const section = useRef<HTMLElement>(null);
	useEffect(() => {
		if (focused) section.current?.scrollIntoView({ block: "center" });
	}, [focused]);
	return (
		<section ref={section} className="space-y-2">
			<div className="flex items-center gap-1.5">
				{icon && <img src={icon} alt="" className="size-3.5" />}
				<span className="text-xs font-medium">
					{provider?.label && provider.label !== account.agent
						? provider.label
						: quotaAgentLabel(account.agent)}
				</span>
			</div>
			<div className="rounded-lg border bg-card/40 p-2.5">
				<div className="flex items-baseline gap-1.5">
					<span className="truncate text-xs font-medium">
						{account.email && !hideEmails ? account.email : account.sourceLabel}
					</span>
					{account.plan && (
						<span className="rounded bg-muted px-1 text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
							{account.plan}
						</span>
					)}
				</div>
				{account.status === "ok" && account.windows.length > 0 ? (
					<div className="mt-2 flex flex-col gap-1.5">
						{account.windows.map((window) => (
							<QuotaWindowRow key={window.id} window={window} />
						))}
					</div>
				) : (
					<div className="mt-1.5 text-[11px] text-muted-foreground">
						{account.status === "signed_out" && provider?.signInCommand ? (
							<>
								<Trans>Signed out</Trans> ·{" "}
								<code>{provider.signInCommand}</code>
							</>
						) : (
							(account.statusDetail ?? <Trans>Usage unavailable.</Trans>)
						)}
					</div>
				)}
			</div>
		</section>
	);
}
