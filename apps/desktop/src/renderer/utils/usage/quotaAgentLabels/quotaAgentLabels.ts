import { BUILTIN_AGENT_LABELS } from "@superset/shared/agent-catalog";
import pick from "lodash/pick";
import type { UsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";

export const QUOTA_AGENT_ORDER = [
	"claude",
	"codex",
	"grok",
	"agy",
	"opencode",
] as const satisfies readonly UsageAccount["agent"][];

export const QUOTA_AGENT_LABELS: Record<string, string> = {
	...pick(BUILTIN_AGENT_LABELS, [...QUOTA_AGENT_ORDER, "pdev"] as const),
	claude: "Claude Code",
	muse: "Muse Code",
	devin: "Devin",
};

export function quotaAgentLabel(
	agent: string,
	descriptors?: readonly { id: string; harness: string; label: string }[],
): string {
	const descriptor = descriptors?.find(
		(entry) => entry.id === agent || entry.harness === agent,
	);
	return descriptor?.label ?? QUOTA_AGENT_LABELS[agent] ?? agent;
}

export type QuotaAgentLabelAccount = Pick<UsageAccount, "agent">;
