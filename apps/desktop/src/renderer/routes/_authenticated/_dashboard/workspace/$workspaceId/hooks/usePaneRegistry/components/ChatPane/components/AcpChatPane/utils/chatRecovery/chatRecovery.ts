import type { ChatTransport } from "@superset/chat/client";

type StoredChat = {
	session: { harnessSessionId: string | null } | null;
	recovery?: Awaited<ReturnType<ChatTransport["getSession"]>>["recovery"];
};

export function chatRecovery(
	stored: StoredChat | null | undefined,
	paneNativeId?: string,
) {
	const nativeId = stored?.session
		? (stored.session.harnessSessionId ?? undefined)
		: paneNativeId;
	return {
		nativeId,
		automatic: Boolean(nativeId && !stored?.recovery),
		needsConsent: stored?.recovery === "resend" || !nativeId,
	};
}
