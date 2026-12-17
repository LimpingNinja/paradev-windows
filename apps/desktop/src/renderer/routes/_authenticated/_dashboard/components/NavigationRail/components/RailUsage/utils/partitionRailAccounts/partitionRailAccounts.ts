import { CLI_QUOTA_PROVIDERS } from "renderer/utils/usage/cliQuotaProviders";
import { QUOTA_AGENT_ORDER as RAIL_AGENT_ORDER } from "renderer/utils/usage/quotaAgentLabels";

const BUILTIN_QUOTA_AGENTS: ReadonlySet<string> = new Set([
	...RAIL_AGENT_ORDER,
	...CLI_QUOTA_PROVIDERS.map((provider) => provider.agent),
	"pdev",
]);

type AgentAccount = { agent: string };
type QuotaDescriptorState = {
	id: string;
	harness: string;
	state: string;
};

function isProvisionalCliAgent(
	agent: string,
	hasSnapshot: boolean,
	cliAgents: ReadonlySet<string>,
): boolean {
	return (
		!hasSnapshot && !cliAgents.has(agent) && !(RAIL_AGENT_ORDER as readonly string[]).includes(agent)
	);
}

export function provisionalCliAccounts<T extends AgentAccount>(
	accounts: readonly T[],
	hasSnapshot: boolean,
	cliAgents: readonly string[],
): T[] {
	const known = new Set(cliAgents);
	return accounts.filter((account) =>
		isProvisionalCliAgent(account.agent, hasSnapshot, known),
	);
}

export function withoutProvisionalCliAccounts<T extends AgentAccount>(
	accounts: readonly T[],
	hasSnapshot: boolean,
	cliAgents: readonly string[],
): T[] {
	const known = new Set(cliAgents);
	return accounts.filter(
		(account) => !isProvisionalCliAgent(account.agent, hasSnapshot, known),
	);
}

const HIDDEN_STATES: ReadonlySet<string> = new Set([
	"disabled",
	"unavailable",
	"incompatible",
]);

const LEGACY_HOST_QUOTA_AGENTS: ReadonlySet<string> = new Set([
	"muse",
	"devin",
]);

export function hiddenQuotaAgents(
	descriptors: readonly QuotaDescriptorState[],
	hasSnapshot: boolean,
	accounts: readonly AgentAccount[] = [],
	isLegacyHost = false,
): ReadonlySet<string> {
	if (!hasSnapshot) return new Set();
	const blocked = new Set<string>();
	const represented = new Set<string>();
	for (const descriptor of descriptors) {
		represented.add(descriptor.id);
		represented.add(descriptor.harness);
		if (!HIDDEN_STATES.has(descriptor.state)) continue;
		blocked.add(descriptor.id);
		blocked.add(descriptor.harness);
	}
	for (const account of accounts) {
		if (represented.has(account.agent)) continue;
		if (BUILTIN_QUOTA_AGENTS.has(account.agent)) continue;
		if (isLegacyHost && LEGACY_HOST_QUOTA_AGENTS.has(account.agent)) continue;
		blocked.add(account.agent);
	}
	return blocked;
}

export function disabledQuotaAgents(
	descriptors: readonly QuotaDescriptorState[],
	hasSnapshot: boolean,
): ReadonlySet<string> {
	return hiddenQuotaAgents(descriptors, hasSnapshot);
}

export function withoutDisabledAccounts<T extends AgentAccount>(
	accounts: readonly T[],
	blocked: ReadonlySet<string>,
): T[] {
	if (blocked.size === 0) return [...accounts];
	return accounts.filter((account) => !blocked.has(account.agent));
}
