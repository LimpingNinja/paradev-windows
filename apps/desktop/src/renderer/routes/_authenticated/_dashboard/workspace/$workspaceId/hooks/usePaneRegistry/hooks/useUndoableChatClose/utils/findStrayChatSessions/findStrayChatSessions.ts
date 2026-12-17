interface ListedChatSession {
	sessionId: string;
	terminalId: string | null;
	live: boolean;
	parentSessionId?: string | null;
}

export function findStrayChatSessions<TSession extends ListedChatSession>(
	sessions: readonly TSession[],
	terminalId: string,
	keptSessionIds: ReadonlySet<string>,
): TSession[] {
	return sessions.filter(
		(session) =>
			session.live &&
			// A delegated chat outlives its parent's tab; it is no stray.
			!session.parentSessionId &&
			session.terminalId === terminalId &&
			!keptSessionIds.has(session.sessionId),
	);
}
