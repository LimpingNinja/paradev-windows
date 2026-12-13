import { useMemo } from "react";
import { useCliQuota } from "renderer/hooks/host-service/useHostUsageQuota";
import { useChatProviders } from "renderer/hooks/useChatProviders";
import {
	type CliQuotaProvider,
	dynamicCliQuotaProviders,
} from "renderer/utils/usage/cliQuotaProviders";
import { LocalQuotaSectionView } from "./components/LocalQuotaSectionView";

export function LocalQuotaSection({
	hostUrl,
	agent,
	agentAliases,
	quotaProviders,
	focusedAgent,
	hideEmails,
}: {
	hostUrl: string | null;
	agent?: string;
	agentAliases?: readonly string[];
	quotaProviders?: readonly CliQuotaProvider[];
	focusedAgent?: string;
	hideEmails?: boolean;
}) {
	const chatProviders = useChatProviders(quotaProviders ? null : hostUrl);
	const providers = useMemo(
		() =>
			quotaProviders ?? dynamicCliQuotaProviders(chatProviders.providers),
		[quotaProviders, chatProviders.providers],
	);
	const { data } = useCliQuota(hostUrl, providers);
	const wanted = agent ? [agent, ...(agentAliases ?? [])] : null;
	return data
		?.filter((account) => !wanted || wanted.includes(account.agent))
		.map((account) => (
			<LocalQuotaSectionView
				key={`${account.agent}:${account.accountKey}`}
				account={account}
				quotaProviders={providers}
				hideEmails={hideEmails}
				focused={focusedAgent === account.agent}
			/>
		));
}
