import {
	type CliUsageAccount,
	useCliQuota,
} from "renderer/hooks/host-service/useHostUsageQuota";
import { LocalQuotaSectionView } from "./components/LocalQuotaSectionView";

export function LocalQuotaSection({
	hostUrl,
	agent,
	focusedAgent,
	hideEmails,
}: {
	hostUrl: string | null;
	agent?: CliUsageAccount["agent"];
	focusedAgent?: string;
	hideEmails?: boolean;
}) {
	const { data } = useCliQuota(hostUrl);
	return data
		?.filter((account) => !agent || account.agent === agent)
		.map((account) => (
			<LocalQuotaSectionView
				key={account.agent}
				account={account}
				hideEmails={hideEmails}
				focused={focusedAgent === account.agent}
			/>
		));
}
