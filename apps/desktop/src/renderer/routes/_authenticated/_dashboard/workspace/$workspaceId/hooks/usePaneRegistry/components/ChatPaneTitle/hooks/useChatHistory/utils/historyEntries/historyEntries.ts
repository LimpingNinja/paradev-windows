import type { ChatTransport } from "@superset/chat/client";
import { presetForAcpHarness } from "@superset/chat/core";
import type { DiscoveredSession } from "@superset/chat/protocol";
import type { ChatSessionTarget } from "renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/utils/focusChatSession";

type SavedSession = Awaited<ReturnType<ChatTransport["listSessions"]>>[number];

export interface HistoryEntry extends ChatSessionTarget {
	key: string;
	updatedAt: number;
}

export function historyEntries(
	saved: SavedSession[],
	native: DiscoveredSession[],
	harness: string,
	current: { presetId?: string; agentConfigId?: string } = {},
	presetFor: (harness: string) => string | undefined = presetForAcpHarness,
): HistoryEntry[] {
	// A journal stays listed when its provider is gone: the pane's own preset
	// (or, failing everything, the harness id) names it until the provider's
	// display record is back. Dropping the rows would hide readable history.
	const presetId = current.presetId ?? presetForAcpHarness(harness) ?? harness;
	const entries = new Map<string, HistoryEntry>();
	for (const session of native) {
		entries.set(session.sessionId, {
			key: session.sessionId,
			presetId,
			harness,
			...(current.agentConfigId
				? { agentConfigId: current.agentConfigId }
				: {}),
			harnessSessionId: session.sessionId,
			sessionId: null,
			title: session.title,
			updatedAt: Date.parse(session.updatedAt ?? "") || 0,
		});
	}
	const byId = new Map(saved.map((session) => [session.sessionId, session]));
	const ordered = saved
		.filter((session) => session.harness === harness)
		.sort(
			(a, b) => Number(b.live) - Number(a.live) || b.updatedAt - a.updatedAt,
		);
	const seen = new Set<string>();
	for (const session of ordered) {
		const key = session.harnessSessionId ?? session.sessionId;
		if (seen.has(key)) continue;
		seen.add(key);
		const discovered = entries.get(key);
		const parent = byId.get(session.parentSessionId ?? "");
		entries.set(key, {
			key,
			presetId,
			harness,
			...(session.parentSessionId
				? {
						linkedParent: {
							sessionId: session.parentSessionId,
							itemId: session.parentItemId ?? "",
							title: parent?.title ?? "",
							presetId: parent ? presetFor(parent.harness) : undefined,
							agentConfigId: parent?.agentConfigId ?? undefined,
						},
					}
				: {}),
			...(session.agentConfigId
				? { agentConfigId: session.agentConfigId }
				: discovered?.agentConfigId
					? { agentConfigId: discovered.agentConfigId }
					: {}),
			harnessSessionId: session.harnessSessionId ?? undefined,
			sessionId: session.sessionId,
			terminalId: session.terminalId ?? undefined,
			title: session.title ?? discovered?.title,
			updatedAt: Math.max(session.updatedAt, discovered?.updatedAt ?? 0),
		});
	}
	return [...entries.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}
