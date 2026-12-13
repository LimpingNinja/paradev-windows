import type { UsageAccount } from "renderer/hooks/host-service/useHostUsageQuota";

export const QUOTA_AGENT_LABELS: Record<string, string> = {
	claude: "Claude Code",
	codex: "Codex",
	grok: "Grok",
	agy: "Antigravity",
	opencode: "OpenCode",
	muse: "Muse Code",
	devin: "Devin",
	pdev: "pdev",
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
