import { z } from "zod";
import type { UsageAccount } from "./types";

type Reader = () => Promise<UsageAccount[]>;

import { acpReaders } from "./acp-readers";
import { nativeReaders } from "./native-readers";
export const cliQuotaReaders = {
	...nativeReaders,
	...acpReaders,
} satisfies Record<string, Reader>;
const readers: Record<string, Reader> = cliQuotaReaders;
export const quotaInput = z.object({
	forceRefresh: z.boolean().optional(),
	includeCliAgents: z.boolean().optional(),
	...Object.fromEntries(
		Object.keys(readers).map((name) => [
			legacyFlag(name),
			z.boolean().optional(),
		]),
	),
});
function legacyFlag(name: string) {
	return `include${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}
export function requestedCliReaders(
	input: Record<string, unknown> | undefined,
): Reader[] {
	return Object.entries(readers)
		.filter(
			([name]) =>
				input?.includeCliAgents === true || input?.[legacyFlag(name)] === true,
		)
		.map(([, reader]) => reader);
}
