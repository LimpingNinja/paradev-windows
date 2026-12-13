import { useNavigate } from "@tanstack/react-router";
import {
	useCliQuota,
	useHostUsageQuota,
} from "renderer/hooks/host-service/useHostUsageQuota";
import { useChatProviders } from "renderer/hooks/useChatProviders";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import { useSettings } from "renderer/stores/settings";
import { dynamicCliQuotaProviders } from "renderer/utils/usage/cliQuotaProviders";
import { quotaAgentLabel } from "renderer/utils/usage/quotaAgentLabels";
import { RailUsageRing } from "../RailUsage/components/RailUsageRing";
import {
	hiddenQuotaAgents,
	provisionalCliAccounts,
	withoutDisabledAccounts,
} from "../RailUsage/utils/partitionRailAccounts";

export function CliRailUsage() {
	const navigate = useNavigate();
	const { activeHostUrl } = useLocalHostService();
	const isShown = useSettings((s) => s.showRailUsage);
	const chatProviders = useChatProviders(isShown ? activeHostUrl : null);
	const cliProviders = dynamicCliQuotaProviders(chatProviders.providers);
	const quota = useCliQuota(isShown ? activeHostUrl : null, cliProviders);
	const display = useHostUsageQuota(
		isShown ? activeHostUrl : null,
		cliProviders,
	);
	if (!isShown) return null;
	const cliAgents = cliProviders.map((provider) => provider.agent);
	const provisional = provisionalCliAccounts(
		display.data ?? [],
		chatProviders.hasSnapshot,
		cliAgents,
	);
	const seen = new Set<string>();
	const deduped = [...(quota.data ?? []), ...provisional].filter((account) => {
		const key = `${account.agent}\n${account.accountKey}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	const accounts = withoutDisabledAccounts(
		deduped,
		hiddenQuotaAgents(
			chatProviders.providers,
			chatProviders.hasSnapshot,
			deduped,
			chatProviders.isLegacyHost,
		),
	);
	return accounts.map((account) => {
		if (account.status !== "ok" || !account.windows.length) return null;
		return (
			<RailUsageRing
				key={`${account.agent}:${account.accountKey}`}
				entry={{ account, rings: account.windows.slice(0, 2) }}
				label={quotaAgentLabel(account.agent, chatProviders.providers)}
				onOpen={() =>
					navigate({
						to: "/settings/usage",
						search: { agent: account.agent, accountKey: account.accountKey },
					})
				}
			/>
		);
	});
}
