import { describe, expect, it } from "bun:test";
import type { ChatTransport } from "@superset/chat/client";
import { historyEntries } from "./historyEntries";

type SavedSession = Awaited<ReturnType<ChatTransport["listSessions"]>>[number];
function saved(overrides: Partial<SavedSession> = {}): SavedSession {
	return {
		sessionId: "saved-1",
		scopeId: "workspace",
		harness: "claude-acp",
		agentConfigId: null,
		launchTerminalId: null,
		harnessSessionId: "native-1",
		epoch: "epoch",
		status: "idle",
		title: "Saved chat",
		queuedCount: 0,
		updatedAt: 1000,
		closedAt: null,
		closedByUser: false,
		live: false,
		terminalId: null,
		...overrides,
	};
}

describe("historyEntries", () => {
	it("keeps an explicitly opened child linked to its parent across providers", () => {
		const entries = historyEntries(
			[
				saved({ sessionId: "parent", harness: "muse-msp", title: "Review" }),
				saved({ parentSessionId: "parent", parentItemId: "item" }),
			],
			[],
			"claude-acp",
			{},
			(id) => (id === "muse-msp" ? "muse" : undefined),
		);
		expect(entries[0]?.linkedParent).toMatchObject({
			sessionId: "parent",
			itemId: "item",
			title: "Review",
			presetId: "muse",
		});
	});

	it("deduplicates native history against saved chats and prefers an open session", () => {
		const entries = historyEntries(
			[
				saved({ sessionId: "stopped-copy", updatedAt: 3000 }),
				saved({ live: true, terminalId: "terminal" }),
			],
			[
				{
					sessionId: "native-1",
					cwd: "/repo",
					title: "Native chat",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			"claude-acp",
		);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			sessionId: "saved-1",
			harnessSessionId: "native-1",
			terminalId: "terminal",
			title: "Saved chat",
		});
	});

	it("keeps a missing provider's saved chats, bound to their config", () => {
		const entries = historyEntries(
			[
				saved({
					harness: "muse-msp",
					harnessSessionId: "native-9",
					agentConfigId: "config-9",
				}),
			],
			[],
			"muse-msp",
			{ presetId: "muse" },
		);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			presetId: "muse",
			harness: "muse-msp",
			agentConfigId: "config-9",
			sessionId: "saved-1",
		});
	});

	it("names unknown-harness history by its harness instead of dropping it", () => {
		const entries = historyEntries(
			[saved({ harness: "gone-acp" })],
			[],
			"gone-acp",
		);
		expect(entries.map((entry) => entry.presetId)).toEqual(["gone-acp"]);
	});

	it("keeps the agent config apart from the preset", () => {
		const entries = historyEntries(
			[saved({ agentConfigId: "config-b" })],
			[
				{
					sessionId: "native-1",
					cwd: "/repo",
					title: "Native chat",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			"claude-acp",
			{ agentConfigId: "config-a" },
		);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			presetId: "claude",
			agentConfigId: "config-b",
			sessionId: "saved-1",
		});

		const nativeOnly = historyEntries(
			[],
			[{ sessionId: "native-9", cwd: "/repo" }],
			"claude-acp",
			{ agentConfigId: "config-a" },
		);
		expect(nativeOnly[0]).toMatchObject({
			presetId: "claude",
			agentConfigId: "config-a",
			sessionId: null,
		});

		const unconfigured = historyEntries([saved()], [], "claude-acp");
		expect(unconfigured[0]?.agentConfigId).toBeUndefined();
	});

	it("keeps provider histories separate and orders native-only chats by recency", () => {
		const entries = historyEntries(
			[saved(), saved({ harness: "codex-acp", harnessSessionId: "other" })],
			[
				{ sessionId: "old", cwd: "/repo" },
				{
					sessionId: "recent",
					cwd: "/repo",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			"claude-acp",
		);
		expect(entries.map((entry) => entry.key)).toEqual([
			"recent",
			"native-1",
			"old",
		]);
		expect(entries[0]).toMatchObject({
			presetId: "claude",
			sessionId: null,
			harnessSessionId: "recent",
		});
	});
});
