import { acpHarnessForPreset } from "@superset/chat/core";
import { QueryClientContext } from "@tanstack/react-query";
import { useCallback, useContext } from "react";
import { useResolveAcpChatEnabled } from "renderer/hooks/useAcpChatEnabled";
import {
	chatProvidersQueryOptions,
	resolveProviderLookups,
} from "renderer/hooks/useChatProviders";

interface AgentPresetSource {
	launchPresetId?: string | null;
	presetId?: string | null;
	iconId?: string | null;
}

/** The preset an agent choice runs; agent ids are per-user config ids. */
export function agentLaunchPreset(agent: AgentPresetSource): string | null {
	return agent.launchPresetId ?? agent.presetId ?? agent.iconId ?? null;
}

/** A new agent opens in chat when its preset has a chat harness and the user opens agents in chat. */
export async function opensInChat(
	presetId: string | null | undefined,
	isChatEnabled: () => Promise<boolean>,
	hasChatHarness: (presetId: string | null | undefined) => boolean = (
		candidate,
	) => Boolean(acpHarnessForPreset(candidate)),
): Promise<boolean> {
	if (!hasChatHarness(presetId)) return false;
	return isChatEnabled();
}

export function useResolveOpenAsChat(
	hostUrl?: string | null,
): (presetId: string | null | undefined) => Promise<boolean> {
	const resolveAcpChatEnabled = useResolveAcpChatEnabled();
	const queryClient = useContext(QueryClientContext);
	return useCallback(
		async (presetId) => {
			if (!hostUrl || !queryClient)
				return opensInChat(presetId, resolveAcpChatEnabled);
			// Host-scoped: an installed provider the compiled-in list has never
			// heard of still opens as a chat, and one the host reports as not
			// ready does not. A host that does not answer keeps the old answer.
			const snapshot = await queryClient
				.ensureQueryData(chatProvidersQueryOptions(hostUrl))
				.catch(() => null);
			const lookups = resolveProviderLookups(snapshot?.providers ?? null);
			return opensInChat(presetId, resolveAcpChatEnabled, (candidate) =>
				Boolean(lookups.byPreset(candidate)?.harness),
			);
		},
		[resolveAcpChatEnabled, queryClient, hostUrl],
	);
}
