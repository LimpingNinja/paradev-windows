import { useLingui } from "@lingui/react/macro";
import { chatStartModes } from "@superset/chat/core";
import { useEffect, useRef } from "react";
import type { CliUsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import { useAgentModelCatalog } from "renderer/hooks/useAgentModelCatalog";
import { LocalQuotaSection } from "renderer/routes/_authenticated/settings/usage/components/LocalQuotaSection";
import { Section } from "../../../AgentFormControls";
import { CliModels } from "./components/CliModels";

export function CliAgentDetails({
	hostUrl,
	agentId,
	presetId,
}: {
	hostUrl: string | null;
	agentId: string;
	presetId: CliUsageAccount["agent"];
}) {
	const { t } = useLingui();
	const modes = chatStartModes(presetId);
	const catalog = useAgentModelCatalog(
		hostUrl,
		[{ id: agentId, presetId }],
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
			<LocalQuotaSection hostUrl={hostUrl} agent={presetId} />
			<CliModels
				models={catalog?.availability === "reported" ? catalog.models : []}
				defaultModelId={catalog?.defaultModel?.id}
				defaultEffort={catalog?.defaultEffort?.label}
				loading={!!hostUrl && (!catalog?.settled || catalog.loading)}
				onRetry={hostUrl ? catalog?.load : undefined}
			/>
			{modes && (
				<Section title={t({ message: "Permissions" })}>
					<ul className="flex flex-wrap gap-1.5 text-xs">
						{modes.modes.map((mode) => (
							<li key={mode.id} className="rounded border bg-card/40 px-2 py-1">
								{mode.label}
								{mode.id === modes.defaultModeId &&
									mode.label !== "Default" && (
										<span className="ml-1 text-muted-foreground">
											({t({ message: "Default" })})
										</span>
									)}
							</li>
						))}
					</ul>
				</Section>
			)}
		</>
	);
}
