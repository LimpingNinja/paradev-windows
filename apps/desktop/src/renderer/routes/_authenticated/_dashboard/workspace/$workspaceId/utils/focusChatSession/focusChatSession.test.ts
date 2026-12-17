import { describe, expect, it } from "bun:test";
import { createWorkspaceStore } from "@superset/panes";
import type { ChatPaneData, PaneViewerData } from "../../types";
import {
	isChatSessionClosed,
	markChatSessionClosed,
} from "../closedChatSessions";
import { addPendingChatStop, readPendingChatStops } from "../pendingChatStops";
import { addChatTab, focusChatSession } from "./focusChatSession";

const session = {
	sessionId: "chat-1",
	presetId: "claude",
	harnessSessionId: "native-1",
	title: "Automation run",
};
const newStore = () => createWorkspaceStore<PaneViewerData>();

describe("focusChatSession", () => {
	it("opens an exact runtime session with its native id, title, and a fresh terminal id", () => {
		const store = newStore();
		markChatSessionClosed(session.sessionId);
		expect(focusChatSession({ store, session })).toBe("added");
		const tab = store.getState().tabs[0];
		if (!tab) throw new Error("Expected a chat tab");
		const data = Object.values(tab.panes)[0]?.data as ChatPaneData;
		expect(data).toMatchObject({
			sessionId: "chat-1",
			agent: { id: "claude", sessionId: "native-1" },
			chatTitle: "Automation run",
		});
		expect(data.terminalId).toBeTruthy();
		expect(data.terminalId).not.toBe(session.sessionId);
		expect(isChatSessionClosed(session.sessionId)).toBe(false);
	});

	it("focuses an existing linked pane and clears closed and pending stop flags", () => {
		const store = newStore();
		const linked = newStore();
		focusChatSession({
			store: linked,
			session: { ...session, terminalId: "live-terminal" },
		});
		linked.getState().addTab({
			panes: [{ kind: "terminal", data: { terminalId: "other" } }],
		});
		markChatSessionClosed(session.sessionId);
		addPendingChatStop("workspace-1", session.sessionId);
		expect(focusChatSession({ store, linkedStores: [linked], session })).toBe(
			"focused",
		);
		expect(store.getState().tabs).toHaveLength(0);
		expect(linked.getState().tabs).toHaveLength(2);
		expect(linked.getState().activeTabId).toBe(linked.getState().tabs[0]?.id);
		expect(isChatSessionClosed(session.sessionId)).toBe(false);
		expect(readPendingChatStops("workspace-1")).not.toContain(
			session.sessionId,
		);
	});

	it("reuses a discovered native session only for the same preset", () => {
		const store = newStore();
		focusChatSession({ store, session: { ...session, sessionId: null } });
		expect(focusChatSession({ store, session })).toBe("focused");
		expect(
			focusChatSession({
				store,
				session: { ...session, sessionId: "chat-2", presetId: "codex" },
			}),
		).toBe("added");
	});

	it("keeps the delegating chat on a linked child pane and focuses it again", () => {
		const store = newStore();
		const linkedParent = {
			sessionId: "parent-1",
			title: "Billing parent",
			itemId: "call-9",
			presetId: "claude",
			agentConfigId: "config-parent",
		};
		expect(
			focusChatSession({
				store,
				session: {
					sessionId: "child-9",
					presetId: "codex",
					agentConfigId: "config-child",
					title: "Billing review",
					linkedParent,
				},
			}),
		).toBe("added");
		const tab = store.getState().tabs[0];
		const data = Object.values(tab?.panes ?? {})[0]?.data as ChatPaneData;
		expect(data.sessionId).toBe("child-9");
		expect(data.chatTitle).toBe("Billing review");
		expect(data.agent).toEqual({ id: "codex", configId: "config-child" });
		expect(data.linkedParent).toEqual(linkedParent);
		expect(data.draftId).toBe("child-9");
		expect(
			focusChatSession({
				store,
				session: {
					sessionId: "child-9",
					presetId: "codex",
					title: "Billing review",
					linkedParent,
				},
			}),
		).toBe("focused");
		expect(store.getState().tabs).toHaveLength(1);
	});

	it("marks an existing tab when the user opens the child explicitly", () => {
		const store = newStore();
		focusChatSession({ store, session });
		const linkedParent = {
			sessionId: "parent",
			title: "Review",
			itemId: "task",
		};
		focusChatSession({ store, session: { ...session, linkedParent } });
		const tabs = store.getState().tabs;
		expect(tabs).toHaveLength(1);
		expect(Object.values(tabs[0]?.panes ?? {})[0]?.data).toMatchObject({
			linkedParent,
		});
	});

	it("reopens a breadcrumb parent with its preset and config when its pane is gone", () => {
		const store = newStore();
		expect(
			focusChatSession({
				store,
				session: {
					sessionId: "parent-1",
					presetId: "claude",
					agentConfigId: "config-parent",
					title: "Billing parent",
				},
			}),
		).toBe("added");
		const data = Object.values(store.getState().tabs[0]?.panes ?? {})[0]
			?.data as ChatPaneData;
		expect(data.agent).toEqual({
			id: "claude",
			configId: "config-parent",
		});
	});

	it("does not focus a native session pane under another config", () => {
		const store = newStore();
		focusChatSession({
			store,
			session: {
				...session,
				sessionId: null,
				agentConfigId: "config-a",
			},
		});
		expect(
			focusChatSession({
				store,
				session: { ...session, sessionId: null, agentConfigId: "config-b" },
			}),
		).toBe("added");
		expect(
			focusChatSession({
				store,
				session: { ...session, sessionId: null, agentConfigId: "config-a" },
			}),
		).toBe("focused");
	});

	it("adds a chat tab even when a pane shows the same agent session", () => {
		const store = newStore();
		focusChatSession({ store, session });
		store.getState().addTab({
			panes: [{ kind: "terminal", data: { terminalId: "active" } }],
		});
		addChatTab({
			store,
			session: { ...session, sessionId: "chat-resumed", terminalId: "t-2" },
			focus: false,
		});
		const tabs = store.getState().tabs;
		expect(tabs).toHaveLength(3);
		expect(Object.values(tabs[2]?.panes ?? {})[0]?.data).toMatchObject({
			sessionId: "chat-resumed",
			terminalId: "t-2",
			agent: { id: "claude", sessionId: "native-1" },
		});
	});
});
