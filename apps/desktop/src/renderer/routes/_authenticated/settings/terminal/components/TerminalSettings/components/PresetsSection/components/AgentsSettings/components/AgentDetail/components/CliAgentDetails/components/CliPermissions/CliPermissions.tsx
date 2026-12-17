import { useLingui } from "@lingui/react/macro";
import { Section } from "../../../../../AgentFormControls";

export function CliPermissions({
	modes,
	defaultModeId,
}: {
	modes: readonly { id: string; label: string }[];
	defaultModeId?: string;
}) {
	const { t } = useLingui();
	if (modes.length === 0) return null;
	return (
		<Section title={t({ message: "Permissions" })}>
			<ul className="flex flex-wrap gap-1.5 text-xs">
				{modes.map((mode) => (
					<li key={mode.id} className="rounded border bg-card/40 px-2 py-1">
						{mode.label}
						{mode.id === defaultModeId && mode.label !== "Default" && (
							<span className="ml-1 text-muted-foreground">
								({t({ message: "Default" })})
							</span>
						)}
					</li>
				))}
			</ul>
		</Section>
	);
}
