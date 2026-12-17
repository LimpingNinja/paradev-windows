import type { UsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";
import { QUOTA_AGENT_ORDER } from "renderer/utils/usage/quotaAgentLabels";

export type QuotaAgent = string;

export const MANAGED_AGENTS = ["claude", "codex"] as const;

/** Agents whose logins Superset can add, switch, and remove. */
export type ManagedAgent = (typeof MANAGED_AGENTS)[number];

/** Agents with accounts in Paradev. Antigravity's are API keys for cloud workspaces; its login on a machine stays its own. */
export type AccountAgent = ManagedAgent | "agy";

export function isManagedAgent(agent: QuotaAgent): agent is ManagedAgent {
	return agent === "claude" || agent === "codex";
}

/**
 * The quota panel's agent sections, in display order. Managed agents keep
 * their section with no login on the host — that is where Add account
 * lives, so hiding it would leave no way to sign in. Other agents have no
 * add flow, so an empty section would be a dead end; they appear once a
 * login exists. Extra agents come from dynamic provider descriptors.
 */
export function visibleQuotaAgents(
	accounts: ReadonlyArray<Pick<UsageAccount, "agent">>,
	extraAgents: readonly string[] = [],
): QuotaAgent[] {
	const order: string[] = [...new Set([...QUOTA_AGENT_ORDER, ...extraAgents])];
	const present = order.filter(
		(agent) =>
			isManagedAgent(agent) ||
			accounts.some((account) => account.agent === agent),
	);
	const unknown = accounts
		.map((account) => account.agent)
		.filter((agent) => !order.includes(agent));
	return [...new Set([...present, ...unknown])];
}
