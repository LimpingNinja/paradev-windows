import { selectionCategoryOf } from "@superset/chat/core";
import {
	type SessionConfigOption,
	sessionConfigOptionSchema,
} from "@superset/chat/protocol";

export function parseConfigOptions(
	input: readonly unknown[],
): SessionConfigOption[] {
	const seen = new Set<string>();
	const parsed: SessionConfigOption[] = [];
	for (const entry of input) {
		const result = sessionConfigOptionSchema.safeParse(entry);
		if (!result.success || seen.has(result.data.id)) continue;
		seen.add(result.data.id);
		parsed.push(result.data);
	}
	return parsed;
}

const TRAIT_TOGGLE_IDS = new Set(["fast", "fast-mode", "thinking"]);

function isTraitToggle(option: SessionConfigOption): boolean {
	return (
		TRAIT_TOGGLE_IDS.has(option.id) &&
		option.options.length === 2 &&
		option.options.some((entry) => entry.id === "on") &&
		option.options.some((entry) => entry.id === "off")
	);
}

export function extraConfigOptions(
	input: readonly unknown[],
): SessionConfigOption[] {
	return parseConfigOptions(input).filter(
		(option) =>
			selectionCategoryOf(option) === undefined &&
			!isTraitToggle(option) &&
			option.options.length > 0,
	);
}

export function configRevision(input: readonly unknown[]): string {
	return parseConfigOptions(input)
		.map(
			(option) =>
				`${option.id}=${option.currentValue ?? ""}:${option.options.map((entry) => entry.id).join(",")}`,
		)
		.join("|");
}

export function selectedChoiceLabel(
	option: SessionConfigOption,
): string | undefined {
	return (
		option.options.find((entry) => entry.id === option.currentValue)?.label ??
		option.currentValue
	);
}
