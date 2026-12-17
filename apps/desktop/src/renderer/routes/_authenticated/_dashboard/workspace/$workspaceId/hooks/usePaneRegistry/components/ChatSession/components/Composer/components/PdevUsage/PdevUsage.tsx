import type { PdevUsageAccount } from "renderer/utils/usage/pdevUsageAccount";
import { useAccountUsage } from "../../../../../../hooks/useAccountUsage";
import { PdevUsageContent } from "./components/PdevUsageContent";

export function PdevUsage({
	workspaceId,
	terminalId,
}: {
	workspaceId: string;
	terminalId: string;
}) {
	const { account, now, pdevSession } = useAccountUsage(
		workspaceId,
		terminalId,
	);
	if (account?.agent !== "pdev") return null;
	const windows = account.windows as PdevUsageAccount["windows"];
	return (
		<PdevUsageContent
			costUsd={pdevSession?.costUsd ?? null}
			now={now}
			windows={windows}
		/>
	);
}
