import { cliChatProviders } from "@superset/chat/core";
export interface CliQuotaProvider {
	agent: string;
	label: string;
	signInCommand?: string;
	legacyFlag?: string;
}

export const CLI_QUOTA_PROVIDERS: readonly CliQuotaProvider[] =
	cliChatProviders;

export const CLI_QUOTA_LABELS: Record<string, string> = Object.fromEntries(
	CLI_QUOTA_PROVIDERS.map((provider) => [provider.agent, provider.label]),
);

export function cliQuotaProvider(
	agent: string | undefined,
	providers: readonly CliQuotaProvider[] = CLI_QUOTA_PROVIDERS,
): CliQuotaProvider | undefined {
	return providers.find((provider) => provider.agent === agent);
}

export function isCliQuotaAgent(
	agent: string | undefined,
	providers: readonly CliQuotaProvider[] = CLI_QUOTA_PROVIDERS,
): boolean {
	return cliQuotaProvider(agent, providers) !== undefined;
}

export type QuotaDescriptor = {
	id: string;
	harness: string;
	label: string;
	capabilities: readonly string[];
	state: string;
	signInCommand?: string;
};

export function dynamicCliQuotaProviders(
	descriptors: readonly QuotaDescriptor[],
	base: readonly CliQuotaProvider[] = CLI_QUOTA_PROVIDERS,
): CliQuotaProvider[] {
	const merged = [...base];
	for (const descriptor of descriptors) {
		if (!descriptor.capabilities.includes("quota")) continue;
		for (const agent of [descriptor.id, descriptor.harness]) {
			if (agent && !merged.some((provider) => provider.agent === agent))
				merged.push({
					agent,
					label: descriptor.label,
					signInCommand: descriptor.signInCommand,
				});
		}
	}
	return merged;
}
