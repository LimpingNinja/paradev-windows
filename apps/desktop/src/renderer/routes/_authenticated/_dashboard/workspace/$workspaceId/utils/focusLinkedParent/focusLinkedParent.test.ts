import { describe, expect, it } from "bun:test";
import { createWorkspaceStore } from "@superset/panes";
import type { PaneViewerData } from "../../types";
import { focusLinkedParent } from "./focusLinkedParent";

const newStore = () => createWorkspaceStore<PaneViewerData>();

function addChat(
	store: ReturnType<typeof newStore>,
	sessionId: string,
	terminalId: string,
) {
	store.getState().addTab({
		panes: [
			{
				kind: "chat-v3",
				data: { terminalId, sessionId, agent: { id: "claude" } },
			},
		],
	});
}

describe("focusLinkedParent", () => {
	it("focuses the parent chat in a linked store", () => {
		const store = newStore();
		const linked = newStore();
		addChat(linked, "parent-1", "terminal-parent");
		addChat(store, "child-1", "terminal-child");
		expect(focusLinkedParent([store, linked], "parent-1")).toBe(true);
		expect(linked.getState().activeTabId).toBe(linked.getState().tabs[0]?.id);
		expect(store.getState().tabs).toHaveLength(1);
	});

	it("reports a parent no store shows", () => {
		const store = newStore();
		addChat(store, "child-1", "terminal-child");
		expect(focusLinkedParent([store], "parent-1")).toBe(false);
		expect(focusLinkedParent([store], "")).toBe(false);
	});

	it("ignores panes that are not chats for the session", () => {
		const store = newStore();
		store.getState().addTab({
			panes: [{ kind: "terminal", data: { terminalId: "parent-1" } }],
		});
		expect(focusLinkedParent([store], "parent-1")).toBe(false);
	});
});
