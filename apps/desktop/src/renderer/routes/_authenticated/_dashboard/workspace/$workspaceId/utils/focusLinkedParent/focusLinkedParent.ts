import type { WorkspaceStore } from "@superset/panes";
import type { StoreApi } from "zustand/vanilla";
import type { ChatPaneData, PaneViewerData } from "../../types";
import { reopenChatSession } from "../closedChatSessions";
import { removePendingChatStop } from "../pendingChatStops";

/**
 * Focuses the open chat pane for a session, in the first store that has it.
 * Returns false when no pane shows it, so the caller can decide whether
 * opening a fresh pane is safe.
 */
export function focusLinkedParent(
	stores: readonly StoreApi<WorkspaceStore<PaneViewerData>>[],
	sessionId: string,
): boolean {
	if (sessionId === "") return false;
	reopenChatSession(sessionId);
	removePendingChatStop(sessionId);
	for (const store of stores) {
		for (const tab of store.getState().tabs) {
			const pane = Object.values(tab.panes).find((candidate) => {
				if (candidate.kind !== "chat-v3") return false;
				return (candidate.data as ChatPaneData).sessionId === sessionId;
			});
			if (pane) {
				store.getState().focusPane(pane.id);
				return true;
			}
		}
	}
	return false;
}
