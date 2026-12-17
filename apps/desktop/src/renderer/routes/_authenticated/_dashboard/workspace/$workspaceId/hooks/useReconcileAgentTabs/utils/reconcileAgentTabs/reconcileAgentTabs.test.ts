import { describe, expect, it } from "bun:test";
import {
	type CreatePaneInput,
	createWorkspaceStore,
	type WorkspaceState,
} from "@superset/panes";
import {
	type ChatPaneData,
	type PaneViewerData,
	PENDING_CLOUD_LAUNCH_PANE_KIND,
} from "../../../../types";
import type { ListedChatSession } from "../chatConversations";
import {
	type ReconcileAgentTabsInput,
	reconcileAgentTabs,
} from "./reconcileAgentTabs";

type Layout = WorkspaceState<PaneViewerData>;

const chat = (
	sessionId: string,
	overrides: Partial<ListedChatSession> = {},
): ListedChatSession => ({
	sessionId,
	harness: "claude-acp",
	harnessSessionId: `native-${sessionId}`,
	title: `Chat ${sessionId}`,
	updatedAt: 100,
	live: true,
	terminalId: `terminal-${sessionId}`,
	closedAt: null,
	closedByUser: false,
	...overrides,
});

const chatPane = (
	terminalId: string,
	sessionId: string | null,
	linkedParent?: ChatPaneData["linkedParent"],
): CreatePaneInput<PaneViewerData> => ({
	kind: "chat-v3",
	data: {
		terminalId,
		sessionId,
		agent: { id: "claude" },
		...(linkedParent ? { linkedParent } : {}),
	} as ChatPaneData,
});

const linkedParent: NonNullable<ChatPaneData["linkedParent"]> = {
	sessionId: "parent",
	title: "Parent",
	itemId: "item-1",
};
const terminalPane = (terminalId: string): CreatePaneInput<PaneViewerData> => ({
	kind: "terminal",
	data: { terminalId },
});
const pendingPane = (terminalId: string): CreatePaneInput<PaneViewerData> => ({
	kind: PENDING_CLOUD_LAUNCH_PANE_KIND,
	data: { draftId: "draft", agentId: "claude", terminalId },
});
const filePane: CreatePaneInput<PaneViewerData> = {
	kind: "file",
	data: { filePath: "README.md", mode: "editor" },
};

function layout(
	...tabs: [
		CreatePaneInput<PaneViewerData>,
		...CreatePaneInput<PaneViewerData>[],
	][]
): Layout {
	const store = createWorkspaceStore<PaneViewerData>();
	for (const panes of tabs) store.getState().addTab({ panes });
	const { version, tabs: built, activeTabId } = store.getState();
	return { version, tabs: built, activeTabId };
}

const noHiding = {
	isChatClosedHere: () => false,
	isChatTerminalHidden: () => false,
	isTerminalHidden: () => false,
	isChatReopenedHere: () => false,
};

function reconcile(overrides: Partial<ReconcileAgentTabsInput> = {}) {
	return reconcileAgentTabs({
		main: layout(),
		linked: [],
		presetFor: (harness) => (harness === "claude-acp" ? "claude" : null),
		hiding: noHiding,
		openedEmpty: false,
		...overrides,
	});
}

const shown = (state: Layout) =>
	state.tabs.flatMap((tab) =>
		Object.values(tab.panes).map((pane) => {
			const data = pane.data as Partial<ChatPaneData>;
			return pane.kind === "chat-v3"
				? `chat:${data.sessionId}@${data.terminalId}`
				: `${pane.kind}:${data.terminalId ?? ""}`;
		}),
	);

describe("reconcileAgentTabs", () => {
	it("gives every open chat and terminal a tab, oldest first", () => {
		const result = reconcile({
			chats: [chat("new", { updatedAt: 300 }), chat("old", { updatedAt: 100 })],
			terminals: [{ terminalId: "shell", createdAt: 200 }],
		});
		expect(shown(result.main)).toEqual([
			"chat:old@terminal-old",
			"terminal:shell",
			"chat:new@terminal-new",
		]);
	});

	it("opens a finished chat, and one with no terminal under its session id", () => {
		const result = reconcile({
			chats: [
				chat("finished", { live: false, terminalId: null }),
				chat("mobile", { terminalId: null, updatedAt: 200 }),
			],
		});
		expect(shown(result.main)).toEqual([
			"chat:finished@finished",
			"chat:mobile@mobile",
		]);
	});

	it("gives a conversation one tab however many sessions its terminal ran", () => {
		const result = reconcile({
			chats: [
				chat("rewound-from", {
					live: false,
					launchTerminalId: "t",
					terminalId: null,
					updatedAt: 100,
				}),
				chat("rewound-to", { terminalId: "t", updatedAt: 200 }),
				chat("restarted", {
					live: false,
					terminalId: null,
					launchTerminalId: "t",
					updatedAt: 50,
				}),
			],
		});
		expect(shown(result.main)).toEqual(["chat:rewound-to@t"]);
	});

	it("opens a stopped conversation on the terminal it launched under", () => {
		const result = reconcile({
			chats: [
				chat("stopped", {
					live: false,
					terminalId: null,
					launchTerminalId: "launch",
				}),
			],
		});
		expect(shown(result.main)).toEqual(["chat:stopped@launch"]);
	});

	it("leaves closed, unsupported and hidden conversations alone", () => {
		const result = reconcile({
			chats: [
				chat("closed-by-host", { live: false, closedAt: 5 }),
				chat("closed-by-user", { live: false, closedByUser: true }),
				chat("unknown", { harness: "unknown" }),
				chat("closed-here"),
				chat("ignored"),
			],
			terminals: [{ terminalId: "backgrounded" }],
			hiding: {
				...noHiding,
				isChatClosedHere: (id) => id === "closed-here",
				isChatTerminalHidden: (id) => id === "terminal-ignored",
				isTerminalHidden: (id) => id === "backgrounded",
			},
		});
		expect(result.changed).toBe(false);
	});

	it("counts every agent pane in every area as showing its conversation", () => {
		const main = layout(
			[chatPane("other-terminal", "by-session")],
			[chatPane("terminal-creating", null)],
			[pendingPane("terminal-pending")],
		);
		const right = layout([chatPane("terminal-right", "right")]);
		const result = reconcile({
			main,
			linked: [right],
			chats: [
				chat("by-session"),
				chat("creating"),
				chat("pending-finished", {
					live: false,
					terminalId: null,
					launchTerminalId: "terminal-pending",
				}),
				chat("right"),
			],
			terminals: [{ terminalId: "terminal-right" }],
		});
		expect(result.changed).toBe(false);
	});

	it("does not open a second tab for a terminal a chat pane shows", () => {
		const result = reconcile({
			main: layout([chatPane("shared", "s")]),
			terminals: [{ terminalId: "shared" }],
		});
		expect(result.changed).toBe(false);
	});

	it("removes a chat the user closed elsewhere unless it was reopened here", () => {
		const main = layout(
			[chatPane("a", "closed")],
			[chatPane("b", "reopened")],
			[chatPane("c", "stopped")],
			[filePane],
		);
		const result = reconcile({
			main,
			chats: [
				chat("closed", { live: false, closedByUser: true }),
				chat("reopened", { live: false, closedByUser: true }),
				chat("stopped", { live: false, closedAt: 5 }),
			],
			hiding: { ...noHiding, isChatReopenedHere: (id) => id === "reopened" },
		});
		expect(shown(result.main)).toEqual([
			"chat:reopened@b",
			"chat:stopped@c",
			"file:",
		]);
	});

	it("removes stored cloud chats the box no longer has open", () => {
		const result = reconcile({
			main: layout([chatPane("x", "kept")], [chatPane("y", "gone")]),
			chats: [chat("kept"), chat("gone", { live: false, closedAt: 5 })],
			shownFromStoredChats: new Set(["kept", "gone"]),
		});
		expect(shown(result.main)).toEqual(["chat:kept@x"]);
	});

	it("collapses two panes on one conversation to the first, across areas", () => {
		const main = layout(
			[chatPane("t1", "same")],
			[terminalPane("shell")],
			[chatPane("t2", "same")],
		);
		const right = layout([terminalPane("shell")]);
		const result = reconcile({ main, linked: [right] });
		expect(shown(result.main)).toEqual(["chat:same@t1", "terminal:shell"]);
		expect(result.linked[0]?.tabs).toHaveLength(0);
	});

	it("keeps the pane in the older tab when a newer one duplicates it", () => {
		const right = layout([terminalPane("resumed")]);
		const main = layout([filePane], [terminalPane("resumed")]);
		const older = (state: Layout): Layout => ({
			...state,
			tabs: state.tabs.map((tab) => ({ ...tab, createdAt: 1 })),
		});
		const result = reconcile({ main, linked: [older(right)] });
		expect(shown(result.main)).toEqual(["file:"]);
		expect(shown(result.linked[0] as Layout)).toEqual(["terminal:resumed"]);
	});

	it("keeps the user's selected tab", () => {
		const main = layout([filePane], [terminalPane("mine")]);
		const selected = main.tabs[0]?.id;
		const result = reconcile({
			main: { ...main, activeTabId: selected ?? null },
			chats: [chat("new")],
		});
		expect(result.main.activeTabId).toBe(selected ?? null);
	});

	it("opens an empty workspace, or one with only setup terminals, on its newest chat", () => {
		for (const main of [layout(), layout([terminalPane("setup")])]) {
			const result = reconcile({
				main,
				openedEmpty: true,
				chats: [
					chat("old", { updatedAt: 1 }),
					chat("newest", { updatedAt: 9 }),
				],
				terminals: [{ terminalId: "late", createdAt: 20 }],
			});
			const active = result.main.tabs.find(
				(tab) => tab.id === result.main.activeTabId,
			);
			expect(shown({ ...result.main, tabs: active ? [active] : [] })).toEqual([
				"chat:newest@terminal-newest",
			]);
		}
	});

	it("selects the oldest new tab when nothing was selected", () => {
		const result = reconcile({
			terminals: [
				{ terminalId: "setup", createdAt: 2 },
				{ terminalId: "agent", createdAt: 1 },
			],
		});
		const active = result.main.tabs.find(
			(tab) => tab.id === result.main.activeTabId,
		);
		expect(active && shown({ ...result.main, tabs: [active] })).toEqual([
			"terminal:agent",
		]);
	});

	it("never opens tabs in a linked area", () => {
		const result = reconcile({
			linked: [layout([filePane])],
			chats: [chat("new")],
		});
		expect(result.linked[0]?.tabs).toHaveLength(1);
		expect(shown(result.main)).toEqual(["chat:new@terminal-new"]);
	});

	it("shows a chat, not a plain terminal tab, when both claim one terminal", () => {
		const older = (state: Layout): Layout => ({
			...state,
			tabs: state.tabs.map((tab, index) => ({ ...tab, createdAt: index })),
		});
		const both = reconcile({
			main: older(layout([terminalPane("t")], [chatPane("t", "s")])),
		});
		expect(shown(both.main)).toEqual(["chat:s@t"]);
		const terminalFirst = reconcile({
			main: layout([terminalPane("t")]),
			chats: [chat("s", { terminalId: "t" })],
			terminals: [{ terminalId: "t" }],
		});
		expect(shown(terminalFirst.main)).toEqual(["chat:s@t"]);
	});

	it("does not reopen a hidden conversation as a terminal tab", () => {
		const result = reconcile({
			chats: [chat("closed-here", { terminalId: "t" })],
			terminals: [{ terminalId: "t" }],
			hiding: { ...noHiding, isChatClosedHere: (id) => id === "closed-here" },
		});
		expect(result.changed).toBe(false);
	});

	it("opens no tab for a delegated chat, only for its parent", () => {
		const result = reconcile({
			chats: [
				chat("parent"),
				chat("child", {
					parentSessionId: "parent",
					parentItemId: "item-1",
					updatedAt: 200,
				}),
			],
		});
		expect(shown(result.main)).toEqual(["chat:parent@terminal-parent"]);
	});

	it("opens no terminal tab for a delegated chat's terminal", () => {
		const result = reconcile({
			chats: [chat("child", { parentSessionId: "parent" })],
			terminals: [{ terminalId: "terminal-child" }],
		});
		expect(result.changed).toBe(false);
	});

	it("does not reopen a delegated chat whose tab was closed", () => {
		const result = reconcile({
			chats: [chat("child", { parentSessionId: "parent" })],
		});
		expect(result.changed).toBe(false);
	});

	it("keeps a deliberately opened delegated tab", () => {
		const main = layout(
			[chatPane("terminal-parent", "parent")],
			[chatPane("terminal-child", "child", linkedParent)],
		);
		const result = reconcile({
			main,
			chats: [
				chat("parent"),
				chat("child", { parentSessionId: "parent", parentItemId: "item-1" }),
			],
		});
		expect(result.changed).toBe(false);
		expect(shown(result.main)).toEqual([
			"chat:parent@terminal-parent",
			"chat:child@terminal-child",
		]);
	});

	it("drops an old automatic tab on a delegated chat, layout only", () => {
		const main = layout(
			[chatPane("terminal-child", "child")],
			[chatPane("terminal-parent", "parent")],
		);
		const result = reconcile({
			main,
			chats: [
				chat("parent"),
				chat("child", { parentSessionId: "parent", parentItemId: "item-1" }),
			],
		});
		expect(shown(result.main)).toEqual(["chat:parent@terminal-parent"]);
	});

	it("leaves an unmarked delegated pane alone until the host lists the chat", () => {
		const main = layout([chatPane("terminal-child", "child")]);
		const result = reconcile({ main });
		expect(result.changed).toBe(false);
	});

	it("unlinks a detached chat's pane and keeps its tab", () => {
		const main = layout([chatPane("terminal-child", "child", linkedParent)]);
		const result = reconcile({
			main,
			chats: [chat("child", { parentSessionId: null })],
		});
		expect(result.changed).toBe(true);
		const pane = Object.values(result.main.tabs[0]?.panes ?? {})[0];
		expect(pane?.kind).toBe("chat-v3");
		const data = pane?.data as ChatPaneData;
		expect(data.sessionId).toBe("child");
		expect(data.linkedParent).toBeUndefined();
		const again = reconcile({
			main: result.main,
			chats: [chat("child", { parentSessionId: null })],
		});
		expect(again.changed).toBe(false);
	});

	it("keeps the linked marker when the host omits the parent field", () => {
		const main = layout([chatPane("terminal-child", "child", linkedParent)]);
		const result = reconcile({ main, chats: [chat("child")] });
		expect(result.changed).toBe(false);
		const pane = Object.values(result.main.tabs[0]?.panes ?? {})[0];
		expect((pane?.data as ChatPaneData).linkedParent).toEqual(linkedParent);
	});

	it("treats a chat the host no longer reports as delegated as a root chat", () => {
		const result = reconcile({
			chats: [chat("parent"), chat("child", { updatedAt: 200 })],
		});
		expect(shown(result.main)).toEqual([
			"chat:parent@terminal-parent",
			"chat:child@terminal-child",
		]);
	});

	it("does not let a delegated chat on its parent's terminal take the parent's tab", () => {
		const result = reconcile({
			chats: [
				chat("parent", { terminalId: "shared", updatedAt: 100 }),
				chat("child", {
					terminalId: "shared",
					parentSessionId: "parent",
					parentItemId: "item-1",
					updatedAt: 300,
				}),
			],
		});
		expect(shown(result.main)).toEqual(["chat:parent@shared"]);
	});

	it("does not let an older delegated chat on its parent's terminal hide the parent", () => {
		const result = reconcile({
			chats: [
				chat("parent", { terminalId: "shared", updatedAt: 300 }),
				chat("child", {
					terminalId: "shared",
					parentSessionId: "parent",
					parentItemId: "item-1",
					updatedAt: 100,
				}),
			],
		});
		expect(shown(result.main)).toEqual(["chat:parent@shared"]);
	});

	it("keeps a deliberately opened delegated tab on its parent's terminal", () => {
		for (const main of [
			layout(
				[chatPane("shared", "parent")],
				[chatPane("shared", "child", linkedParent)],
			),
			layout(
				[chatPane("shared", "child", linkedParent)],
				[chatPane("shared", "parent")],
			),
		]) {
			const result = reconcile({
				main,
				chats: [
					chat("parent", { terminalId: "shared" }),
					chat("child", {
						terminalId: "shared",
						parentSessionId: "parent",
						parentItemId: "item-1",
					}),
				],
			});
			expect(result.changed).toBe(false);
			expect(shown(result.main)).toHaveLength(2);
		}
	});

	it("opens the parent's tab beside a deliberate delegated tab on the same terminal", () => {
		const main = layout([chatPane("shared", "child", linkedParent)]);
		const result = reconcile({
			main,
			chats: [
				chat("parent", { terminalId: "shared" }),
				chat("child", {
					terminalId: "shared",
					parentSessionId: "parent",
					parentItemId: "item-1",
				}),
			],
		});
		expect(shown(result.main)).toEqual([
			"chat:child@shared",
			"chat:parent@shared",
		]);
	});

	it("collapses duplicate delegated panes by session, not by terminal", () => {
		const main = layout(
			[chatPane("shared", "parent")],
			[chatPane("shared", "child", linkedParent)],
			[chatPane("other-terminal", "child", linkedParent)],
		);
		const result = reconcile({
			main,
			chats: [
				chat("parent", { terminalId: "shared" }),
				chat("child", {
					terminalId: "shared",
					parentSessionId: "parent",
					parentItemId: "item-1",
				}),
			],
		});
		expect(shown(result.main)).toEqual([
			"chat:parent@shared",
			"chat:child@shared",
		]);
	});

	it("keeps a stored chat reopened here when the box reports it closed", () => {
		const result = reconcile({
			main: layout([chatPane("x", "reopened")], [chatPane("y", "gone")]),
			chats: [
				chat("reopened", { live: false, closedAt: 5 }),
				chat("gone", { live: false, closedAt: 5 }),
			],
			shownFromStoredChats: new Set(["reopened", "gone"]),
			hiding: { ...noHiding, isChatReopenedHere: (id) => id === "reopened" },
		});
		expect(shown(result.main)).toEqual(["chat:reopened@x"]);
	});
});
