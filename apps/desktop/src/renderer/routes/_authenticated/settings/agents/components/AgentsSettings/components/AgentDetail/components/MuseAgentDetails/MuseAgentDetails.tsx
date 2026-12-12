import { useEffect, useRef } from "react";
import { useAgentModelCatalog } from "renderer/hooks/useAgentModelCatalog";
import { MuseQuotaSection } from "renderer/routes/_authenticated/settings/usage/components/MuseQuotaSection";
import { MuseModels } from "./components/MuseModels";

export function MuseAgentDetails({
	hostUrl,
	agentId,
}: {
	hostUrl: string | null;
	agentId: string;
}) {
	const catalog = useAgentModelCatalog(
		hostUrl,
		[{ id: agentId, presetId: "muse" }],
		"chat",
	)[agentId];
	const load = useRef(catalog?.load);
	load.current = catalog?.load;
	const key = catalog?.key;
	useEffect(() => {
		if (key) load.current?.();
	}, [key]);
	return (
		<>
			<MuseQuotaSection hostUrl={hostUrl} />
			<MuseModels
				models={catalog?.availability === "reported" ? catalog.models : []}
				defaultModelId={catalog?.defaultModel?.id}
				loading={!!hostUrl && (!catalog?.settled || catalog.loading)}
				onRetry={hostUrl ? catalog?.load : undefined}
			/>
		</>
	);
}
