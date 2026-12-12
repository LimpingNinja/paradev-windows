import { useMuseQuota } from "renderer/hooks/host-service/useHostUsageQuota";
import { MuseQuotaSectionView } from "./components/MuseQuotaSectionView";
export function MuseQuotaSection({ hostUrl }: { hostUrl: string | null }) {
	const { data } = useMuseQuota(hostUrl);
	return <MuseQuotaSectionView accounts={data ?? []} />;
}
