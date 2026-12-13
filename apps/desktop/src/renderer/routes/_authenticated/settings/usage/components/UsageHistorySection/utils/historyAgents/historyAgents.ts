import type { ChartConfig } from "@superset/ui/chart";
import { AGENT_CHART_CONFIG, AGENT_ORDER } from "../../constants";

export interface HistoryAgentDescriptor {
	id: string;
	harness: string;
	label: string;
	iconUrl?: string;
}

type KnownAgent = keyof typeof AGENT_CHART_CONFIG;

function isKnownAgent(agent: string): agent is KnownAgent {
	return agent in AGENT_CHART_CONFIG;
}

function descriptorFor(
	agent: string,
	descriptors?: readonly HistoryAgentDescriptor[],
): HistoryAgentDescriptor | undefined {
	return descriptors?.find(
		(entry) => entry.id === agent || entry.harness === agent,
	);
}

function hashAgent(agent: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < agent.length; i++) {
		hash ^= agent.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

export function historyAgentLabel(
	agent: string,
	descriptors?: readonly HistoryAgentDescriptor[],
): string {
	if (isKnownAgent(agent)) return AGENT_CHART_CONFIG[agent].label;
	return descriptorFor(agent, descriptors)?.label ?? agent;
}

export function historyAgentColor(agent: string): string {
	if (isKnownAgent(agent)) return AGENT_CHART_CONFIG[agent].color;
	return `hsl(${hashAgent(agent) % 360} 52% 50%)`;
}

export function historyAgentIconUrl(
	agent: string,
	descriptors?: readonly HistoryAgentDescriptor[],
): string | undefined {
	return descriptorFor(agent, descriptors)?.iconUrl;
}

/** Recharts treats a dotted dataKey as a nested path and a chart CSS
 * variable cannot carry one, so provider ids get a stable flattened key. */
export function historySeriesKey(agent: string): string {
	const flattened = agent.replace(/[^A-Za-z0-9_-]/g, "_");
	return flattened === agent
		? flattened
		: `${flattened}_${hashAgent(agent).toString(36)}`;
}

export function historyAgentsInBuckets(
	buckets: readonly { agents: Record<string, unknown> }[] | undefined | null,
): string[] {
	if (!buckets) return [];
	const present = new Set<string>();
	for (const bucket of buckets) {
		for (const agent of Object.keys(bucket.agents)) present.add(agent);
	}
	const known = AGENT_ORDER.filter((agent) => present.has(agent));
	const unknown = [...present]
		.filter((agent) => !isKnownAgent(agent))
		.sort((a, b) => a.localeCompare(b));
	return [...known, ...unknown];
}

export function historyChartConfig(
	agents: readonly string[],
	descriptors?: readonly HistoryAgentDescriptor[],
): ChartConfig {
	const config: ChartConfig = {};
	for (const agent of agents) {
		config[historySeriesKey(agent)] = {
			label: historyAgentLabel(agent, descriptors),
			color: historyAgentColor(agent),
		};
	}
	for (const agent of AGENT_ORDER) {
		config[agent] ??= AGENT_CHART_CONFIG[agent];
	}
	return config;
}
