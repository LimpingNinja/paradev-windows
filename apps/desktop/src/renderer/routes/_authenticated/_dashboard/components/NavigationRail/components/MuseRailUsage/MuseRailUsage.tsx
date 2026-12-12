import { useNavigate } from "@tanstack/react-router";
import { useMuseQuota } from "renderer/hooks/host-service/useHostUsageQuota";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import { useSettings } from "renderer/stores/settings";
import { RailUsageRing } from "../RailUsage/components/RailUsageRing";

export function MuseRailUsage() {
	const navigate = useNavigate();
	const { activeHostUrl } = useLocalHostService();
	const isShown = useSettings((s) => s.showRailUsage);
	const quota = useMuseQuota(isShown ? activeHostUrl : null);
	const account = quota.data?.find((entry) => entry.status === "ok");
	if (!isShown || !account || !account.windows.length) return null;
	return (
		<RailUsageRing
			entry={{ account, rings: account.windows }}
			onOpen={() =>
				navigate({
					to: "/settings/usage",
					search: { agent: account.agent, accountKey: account.accountKey },
				})
			}
		/>
	);
}
