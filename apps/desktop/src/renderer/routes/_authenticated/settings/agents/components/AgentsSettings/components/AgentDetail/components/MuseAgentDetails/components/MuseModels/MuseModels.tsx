import { Trans, useLingui } from "@lingui/react/macro";
import type { CatalogModel } from "@superset/shared/agent-models";
import { Button } from "@superset/ui/button";
import { Section } from "../../../../../AgentFormControls";

export function MuseModels({
	models,
	defaultModelId,
	loading,
	onRetry,
}: {
	models: CatalogModel[];
	defaultModelId?: string;
	loading: boolean;
	onRetry?: () => void;
}) {
	const { t } = useLingui();
	return (
		<Section title={t({ message: "Models" })}>
			{models.length ? (
				<ul className="divide-y rounded-lg border bg-card/40 text-xs">
					{models.map((model) => (
						<li
							key={model.id}
							className="flex flex-wrap items-center gap-2 px-3 py-2"
						>
							<span className="break-all font-medium" title={model.id}>
								{model.label}
							</span>
							{model.id === defaultModelId && (
								<span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
									<Trans>Default</Trans>
								</span>
							)}
							{model.efforts?.length ? (
								<span className="ml-auto text-muted-foreground">
									{model.efforts.map((effort) => effort.label).join(" · ")}
								</span>
							) : null}
						</li>
					))}
				</ul>
			) : (
				<div className="flex items-center gap-2 text-xs text-muted-foreground">
					{loading ? <Trans>Loading...</Trans> : <Trans>Unavailable</Trans>}
					{!loading && onRetry && (
						<Button size="sm" variant="outline" onClick={onRetry}>
							<Trans>Retry</Trans>
						</Button>
					)}
				</div>
			)}
		</Section>
	);
}
