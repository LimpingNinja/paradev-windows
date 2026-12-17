import type { WorkspaceStore } from "@superset/panes";
import type { StoreApi } from "zustand/vanilla";
import type { ChatPaneData, PaneViewerData } from "../../types";
import { reopenChatSession } from "../closedChatSessions";
import { removePendingChatStop } from "../pendingChatStops";

export interface ChatSessionTarget {
	sessionId: string | null;
	presetId: string;
	harness?: string;
	/** The host agent config the chat runs under, kept apart from the preset. */
	agentConfigId?: string;
	harnessSessionId?: string;
	terminalId?: string;
	title?: string;
	/** The delegating chat, kept on the new pane for its breadcrumb. */
	linkedParent?: ChatPaneData["linkedParent"];
}

export function focusChatSession({
	store,
	linkedStores = [],
	session,
}: {
	store: StoreApi<WorkspaceStore<PaneViewerData>>;
	linkedStores?: readonly StoreApi<WorkspaceStore<PaneViewerData>>[];
	session: ChatSessionTarget;
}): "focused" | "added" {
	if (session.sessionId) {
		reopenChatSession(session.sessionId);
		removePendingChatStop(session.sessionId);
	}
	for (const paneStore of [store, ...linkedStores]) {
		for (const tab of paneStore.getState().tabs) {
			const pane = Object.values(tab.panes).find((pane) => {
				if (pane.kind !== "chat-v3") return false;
				const data = pane.data as ChatPaneData;
				return (
					(session.sessionId !== null &&
						data.sessionId === session.sessionId) ||
					(data.agent?.id === session.presetId &&
						session.harnessSessionId !== undefined &&
						data.agent?.sessionId === session.harnessSessionId &&
						// The same native id under another profile is another chat.
						(!session.agentConfigId ||
							!data.agent?.configId ||
							data.agent.configId === session.agentConfigId))
				);
			});
			if (pane) {
				const data = pane.data as ChatPaneData;
				if (session.linkedParent && !data.linkedParent) {
					paneStore.getState().setPaneData({
						paneId: pane.id,
						data: { ...data, linkedParent: session.linkedParent },
					});
				}
				paneStore.getState().focusPane(pane.id);
				return "focused";
			}
		}
	}
	addChatTab({ store, session });
	return "added";
}

export function addChatTab({
	store,
	session,
	focus = true,
}: {
	store: StoreApi<WorkspaceStore<PaneViewerData>>;
	session: ChatSessionTarget;
	focus?: boolean;
}): void {
	store.getState().addTab({
		focus,
		panes: [
			{
				kind: "chat-v3",
				data: {
					terminalId: session.terminalId ?? crypto.randomUUID(),
					sessionId: session.sessionId,
					agent: {
						id: session.presetId,
						...(session.harness ? { harness: session.harness } : {}),
						...(session.agentConfigId
							? { configId: session.agentConfigId }
							: {}),
						...(session.harnessSessionId
							? { sessionId: session.harnessSessionId }
							: {}),
					},
					...(session.title ? { chatTitle: session.title } : {}),
					...(session.linkedParent
						? {
								linkedParent: session.linkedParent,
								draftId: session.sessionId ?? undefined,
							}
						: {}),
				} satisfies ChatPaneData,
			},
		],
	});
}
