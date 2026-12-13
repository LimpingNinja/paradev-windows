import type { ChatTransport } from "@superset/chat/client";
import { presetForAcpHarness } from "@superset/chat/core";
import type { ChatSessionTarget } from "../../utils/focusChatSession";

type SessionResult = Awaited<ReturnType<ChatTransport["getSession"]>>;
type SessionList = Awaited<ReturnType<ChatTransport["listSessions"]>>;

export function chatSessionTarget({
	result,
	sessions,
	sessionId,
	workspaceId,
	presetFor = presetForAcpHarness,
}: {
	result: SessionResult;
	sessions: SessionList;
	sessionId: string;
	workspaceId: string;
	presetFor?: (harness: string) => string | undefined;
}): ChatSessionTarget | null {
	const session = result.session;
	if (session?.sessionId !== sessionId || session.scopeId !== workspaceId)
		return null;
	// A run link opens the journal even when its provider is gone; the
	// harness names the pane until the provider's record is back.
	const presetId = presetFor(session.harness) ?? session.harness;
	const live = result.live
		? sessions.find((entry) => entry.sessionId === sessionId && entry.live)
		: undefined;
	return {
		sessionId,
		presetId,
		harness: session.harness,
		...(session.agentConfigId ? { agentConfigId: session.agentConfigId } : {}),
		harnessSessionId: session.harnessSessionId ?? undefined,
		terminalId: live?.terminalId ?? undefined,
		title: session.title ?? undefined,
	};
}
