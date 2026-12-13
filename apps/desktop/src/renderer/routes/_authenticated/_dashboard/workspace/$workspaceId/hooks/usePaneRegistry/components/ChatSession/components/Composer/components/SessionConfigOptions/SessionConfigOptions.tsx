import type { SessionConfigOption } from "@superset/chat/protocol";
import { useMemo } from "react";
import { SessionConfigOptionMenu } from "./components/SessionConfigOptionMenu";
import { configRevision, extraConfigOptions } from "./utils/extraConfigOptions";

export type SessionConfigOptionsProps = {
	configOptions?: readonly SessionConfigOption[];
	onSetConfigOption?: (configId: string, value: string) => unknown;
	disabled?: boolean;
};

export function SessionConfigOptions({
	configOptions,
	onSetConfigOption,
	disabled = false,
}: SessionConfigOptionsProps) {
	const extra = useMemo(
		() => extraConfigOptions(configOptions ?? []),
		[configOptions],
	);
	const revision = useMemo(
		() => configRevision(configOptions ?? []),
		[configOptions],
	);
	if (!onSetConfigOption || extra.length === 0) return null;
	return (
		<>
			{extra.map((option) => (
				<SessionConfigOptionMenu
					disabled={disabled}
					key={option.id}
					onSetConfigOption={onSetConfigOption}
					option={option}
					revision={revision}
				/>
			))}
		</>
	);
}
