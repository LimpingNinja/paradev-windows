import { Trans, useLingui } from "@lingui/react/macro";
import {
	type CatalogModel,
	filterModelCatalog,
} from "@superset/shared/agent-models";
import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { useState } from "react";
import { Section } from "../../../../../AgentFormControls";

export function CliModels({
	models,
	defaultModelId,
	defaultEffort,
	loading,
	onRetry,
}: {
	models: CatalogModel[];
	defaultModelId?: string;
	defaultEffort?: string;
	loading: boolean;
	onRetry?: () => void;
}) {
	const { t } = useLingui();
	const [query, setQuery] = useState("");
	const searchable = models.length > 8;
	const filtered = filterModelCatalog(models, {
		query: searchable ? query : undefined,
	});
	const defaultModel = filtered.find((model) => model.id === defaultModelId);
	const visible = defaultModel
		? [defaultModel, ...filtered.filter((model) => model !== defaultModel)]
		: filtered;

	return (
		<Section title={t({ message: "Models" })}>
			{models.length ? (
				<div className="space-y-2">
					{searchable && (
						<Input
							type="search"
							placeholder={t({ message: "Search models" })}
							aria-label={t({ message: "Search models" })}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					)}
					{!visible.length ? (
						<p className="text-xs text-muted-foreground">
							<Trans>No matching models</Trans>
						</p>
					) : (
						<ul className="max-h-72 divide-y overflow-y-auto rounded-lg border bg-card/40 text-xs">
							{visible.map((model) => (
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
											{defaultEffort && <> · {defaultEffort}</>}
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
					)}
				</div>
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
