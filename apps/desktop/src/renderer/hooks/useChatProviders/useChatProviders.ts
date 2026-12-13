import {
	chatHarnessForPreset,
	chatStartModes,
	presetForAnyHarness,
} from "@superset/chat/core";
import { BUILTIN_TERMINAL_AGENTS } from "@superset/shared/agent-command";
import type {
	ProviderDescriptor,
	ProviderSnapshot,
} from "@superset/shared/chat-providers";
import { isMissingProcedureError } from "@superset/shared/missing-procedure-error";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useMemo, useRef } from "react";
import {
	getHostServiceClientByUrl,
	hostServiceQueryRetry,
	hostServiceQueryRetryDelay,
} from "renderer/lib/host-service-client";
import { LocalHostServiceContext } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider/LocalHostServiceProvider";

export const CHAT_PROVIDERS_QUERY_KEY = ["host-chat-providers"] as const;

export function chatProvidersQueryKey(
	hostUrl: string | null,
	organizationId?: string | null,
) {
	return organizationId
		? ([...CHAT_PROVIDERS_QUERY_KEY, hostUrl, organizationId] as const)
		: ([...CHAT_PROVIDERS_QUERY_KEY, hostUrl] as const);
}

/** The providers a host without the providers procedure can run: the built-ins compiled into it. */
export function legacyChatProviders(): ProviderDescriptor[] {
	return BUILTIN_TERMINAL_AGENTS.flatMap((agent) => {
		const harness = chatHarnessForPreset(agent.id);
		if (!harness) return [];
		const modes = chatStartModes(agent.id);
		const descriptor: ProviderDescriptor = {
			id: agent.id,
			harness,
			label: agent.label,
			binary: agent.id,
			description: agent.description ?? "",
			publisher: "paradev",
			version: "bundled",
			source: "builtin",
			state: "ready",
			digest: "bundled",
			access: [],
			capabilities: ["chat", "terminal", "models", "delegate"],
			...(modes ? { startModes: { ...modes, modes: [...modes.modes] } } : {}),
		};
		return [descriptor];
	});
}

async function fetchChatProviders(
	fetchList: () => Promise<ProviderSnapshot>,
): Promise<ProviderSnapshot> {
	try {
		return await fetchList();
	} catch (error) {
		// Only a host that predates the procedure gets the built-in list. An
		// auth, policy or connection failure is not an old host: it propagates
		// so callers keep treating availability as unknown.
		if (isMissingProcedureError(error)) {
			return {
				revision: "legacy",
				providers: legacyChatProviders(),
				canManage: false,
			};
		}
		throw error;
	}
}

export function chatProvidersQueryOptions(
	hostUrl: string | null,
	organizationId?: string | null,
) {
	return {
		queryKey: chatProvidersQueryKey(hostUrl, organizationId),
		queryFn: (): Promise<ProviderSnapshot> => {
			if (!hostUrl) throw new Error("no host url");
			return fetchChatProviders(() =>
				getHostServiceClientByUrl(hostUrl).providers.list.query(),
			);
		},
		staleTime: 30_000,
		retry: hostServiceQueryRetry,
		retryDelay: hostServiceQueryRetryDelay,
	};
}

export interface ChatProviderLookups {
	byPreset: (id?: string | null) => ProviderDescriptor | undefined;
	byHarness: (harness?: string | null) => ProviderDescriptor | undefined;
}

/**
 * Lookups over one host's snapshot. `null` means the snapshot is not known
 * yet (loading, or the host did not answer): the built-ins answer instead, so
 * an unreachable host never makes its chats disappear. A loaded snapshot
 * answers strictly — a provider it does not list as ready is not launched.
 */
export function resolveProviderLookups(
	providers: readonly ProviderDescriptor[] | null,
): ChatProviderLookups {
	const known = providers ?? legacyChatProviders();
	const legacy = providers === null ? known : legacyChatProviders();
	return {
		byPreset: (id) =>
			id
				? known.find(
						(provider) => provider.id === id && provider.state === "ready",
					)
				: undefined,
		byHarness: (harness) => {
			if (!harness) return undefined;
			const listed = known.find(
				(provider) =>
					provider.harness === harness && provider.source !== "catalog",
			);
			if (listed) return listed;
			// A journal can outlive its provider, including on a pre-ACP harness
			// id. Naming it from the built-ins keeps the chat readable; it does
			// not make it launchable, because byPreset never sees this answer.
			const presetId = presetForAnyHarness(harness);
			return presetId
				? legacy.find((provider) => provider.id === presetId)
				: undefined;
		},
	};
}

/** The harness a new chat for this preset runs on, when the host can run it now. */
export function chatHarnessFor(
	lookups: ChatProviderLookups,
	presetId: string | null | undefined,
): string | undefined {
	return lookups.byPreset(presetId)?.harness;
}

/**
 * What one host can run as a chat, from its revisioned provider snapshot.
 * Keyed by host URL: registries are never shared across hosts, and the query
 * refetches on focus because installs also happen from the CLI. `revision`
 * is empty while the snapshot is unknown; `providers` is then empty and the
 * lookups fall back to the built-ins.
 */
export function useChatProviders(hostUrl?: string | null): {
	providers: ProviderDescriptor[];
	byPreset: ChatProviderLookups["byPreset"];
	byHarness: ChatProviderLookups["byHarness"];
	canManage: boolean;
	revision: string;
	hasSnapshot: boolean;
	isLegacyHost: boolean;
	isLoading: boolean;
	refresh: () => void;
} {
	const queryClient = useQueryClient();
	const hostContext = useContext(LocalHostServiceContext);
	const organizationId = hostContext?.activeOrganizationId ?? null;
	const lastHostRef = useRef<{
		hostUrl: string;
		organizationId: string | null;
	} | null>(null);
	useEffect(() => {
		if (hostUrl) lastHostRef.current = { hostUrl, organizationId };
	}, [hostUrl, organizationId]);
	const target =
		hostUrl ??
		(lastHostRef.current?.organizationId === organizationId && organizationId
			? lastHostRef.current.hostUrl
			: null);
	const query = useQuery({
		...chatProvidersQueryOptions(target, organizationId),
		enabled: target !== null && hostUrl !== null && hostUrl !== undefined,
		refetchOnWindowFocus: "always",
	});
	const snapshot = query.data;
	const lookups = useMemo(
		() => resolveProviderLookups(snapshot?.providers ?? null),
		[snapshot],
	);
	const refresh = useCallback(() => {
		void queryClient.invalidateQueries({
			queryKey: chatProvidersQueryKey(target, organizationId),
		});
	}, [queryClient, target, organizationId]);
	return useMemo(
		() => ({
			providers: snapshot?.providers ?? [],
			byPreset: lookups.byPreset,
			byHarness: lookups.byHarness,
			canManage: snapshot?.canManage ?? false,
			revision: snapshot?.revision ?? "",
			hasSnapshot: snapshot !== undefined,
			isLegacyHost: snapshot?.revision === "legacy",
			isLoading: query.isPending && snapshot === undefined,
			refresh,
		}),
		[snapshot, lookups, query.isPending, refresh],
	);
}
