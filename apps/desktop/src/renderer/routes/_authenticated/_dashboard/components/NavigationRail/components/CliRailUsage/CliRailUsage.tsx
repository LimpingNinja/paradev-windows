import { useNavigate } from "@tanstack/react-router";
import { useCliQuota } from "renderer/hooks/host-service/useHostUsageQuota";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import { useSettings } from "renderer/stores/settings";
import { RailUsageRing } from "../RailUsage/components/RailUsageRing";

export function CliRailUsage() {
	const navigate = useNavigate();
	const { activeHostUrl } = useLocalHostService();
	const isShown = useSettings((s) => s.showRailUsage);
	const quota = useCliQuota(isShown ? activeHostUrl : null);
	if (!isShown) return null;
	return quota.data?.map((account) => {
		if (account.status !== "ok" || !account.windows.length) return null;
		return (
			<RailUsageRing
				key={`${account.agent}:${account.accountKey}`}
				entry={{ account, rings: account.windows.slice(0, 2) }}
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
