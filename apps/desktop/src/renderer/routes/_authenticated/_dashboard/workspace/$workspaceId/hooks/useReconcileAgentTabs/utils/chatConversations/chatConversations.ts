export interface ListedChatSession {
	sessionId: string;
	harness: string;
	agentConfigId?: string | null;
	harnessSessionId: string | null;
	title: string | null;
	updatedAt: number;
	live: boolean;
	terminalId: string | null;
	launchTerminalId?: string | null;
	closedAt?: number | null;
	closedByUser?: boolean;
	/** Set when another chat delegated to this one; such chats get no tab of their own. */
	parentSessionId?: string | null;
	parentItemId?: string | null;
}

export interface ChatConversation {
	key: string;
	sessionIds: string[];
	current: ListedChatSession;
	open: boolean;
	updatedAt: number;
}

export function chatConversationKey(session: ListedChatSession): string {
	return session.terminalId ?? session.launchTerminalId ?? session.sessionId;
}

export function isChatSessionOpen(session: ListedChatSession): boolean {
	return session.live || (!session.closedAt && session.closedByUser !== true);
}

export function chatConversations(
	sessions: readonly ListedChatSession[],
): ChatConversation[] {
	const byKey = new Map<string, ListedChatSession[]>();
	for (const session of sessions) {
		// A delegated chat never shares its parent's conversation, even on the
		// same terminal, so it cannot take over the parent's tab.
		const key = session.parentSessionId
			? `linked:${session.sessionId}`
			: chatConversationKey(session);
		byKey.set(key, [...(byKey.get(key) ?? []), session]);
	}
	return [...byKey.values()].map((rows) => {
		const newestFirst = [...rows].sort((a, b) => b.updatedAt - a.updatedAt);
		const current =
			newestFirst.find((row) => row.live) ??
			(newestFirst[0] as ListedChatSession);
		return {
			key: chatConversationKey(current),
			sessionIds: rows.map((row) => row.sessionId),
			current,
			open: isChatSessionOpen(current),
			updatedAt: Math.max(...rows.map((row) => row.updatedAt)),
		};
	});
}
