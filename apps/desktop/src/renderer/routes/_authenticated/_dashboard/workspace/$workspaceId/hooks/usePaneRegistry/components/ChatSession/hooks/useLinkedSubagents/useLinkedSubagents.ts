import { workspaceTrpc } from "@superset/workspace-client";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
	indexLinkedSubagents,
	type LinkedSubagent,
} from "../../utils/linkedSubagents";

interface LinkedListQuery {
	data: readonly unknown[] | undefined;
	error: unknown;
	refetch: () => Promise<unknown>;
}

interface LinkedChildInput {
	workspaceId: string;
	parentSessionId: string;
	childSessionId: string;
}

interface LinkedMutation {
	mutateAsync: (input: LinkedChildInput) => Promise<unknown>;
}

interface StopMutation {
	mutateAsync: (input: {
		workspaceId: string;
		childSessionId: string;
	}) => Promise<unknown>;
}

interface LinkedSubagentsClient {
	subagents: {
		list: {
			useQuery: (
				input: { workspaceId: string; parentSessionId: string },
				options: {
					enabled: boolean;
					retry: false;
					staleTime: number;
				},
			) => LinkedListQuery;
		};
		archive: { useMutation: () => LinkedMutation };
		detach: { useMutation: () => LinkedMutation };
		stop: { useMutation: () => StopMutation };
	};
}

// The host router gains `subagents` with cross-provider children. A host
// from before it answers with an error, which this hook reads as no links.
const linkedTrpc = workspaceTrpc as unknown as LinkedSubagentsClient;

const NO_LINKS: ReadonlyMap<string, LinkedSubagent> = new Map();
const NO_CHILDREN: readonly LinkedSubagent[] = [];

/**
 * The child chats a host linked to this session's delegation calls, by the
 * call's item id. Any failure — an older host, a refused workspace, a lost
 * connection — leaves the native nested view in place.
 */
export function useLinkedSubagents({
	workspaceId,
	parentSessionId,
	refreshKey,
	enabled,
}: {
	workspaceId: string;
	parentSessionId: string;
	/** Changes when a delegation call in the parent changes state. */
	refreshKey: string;
	enabled: boolean;
}): {
	byParentItemId: ReadonlyMap<string, LinkedSubagent>;
	children: readonly LinkedSubagent[];
	supported: boolean;
	archive: (child: LinkedSubagent) => Promise<boolean>;
	detach: (child: LinkedSubagent) => Promise<boolean>;
	stop: (child: LinkedSubagent) => Promise<boolean>;
} {
	const query = linkedTrpc.subagents.list.useQuery(
		{ workspaceId, parentSessionId },
		{
			enabled: enabled && workspaceId !== "" && parentSessionId !== "",
			retry: false,
			staleTime: 0,
		},
	);
	const archiveMutation = linkedTrpc.subagents.archive.useMutation();
	const detachMutation = linkedTrpc.subagents.detach.useMutation();
	const stopMutation = linkedTrpc.subagents.stop.useMutation();
	const refetchRef = useRef(query.refetch);
	refetchRef.current = query.refetch;
	useEffect(() => {
		if (!enabled || refreshKey === "") return;
		void refetchRef.current().catch(() => undefined);
	}, [enabled, refreshKey]);

	const byParentItemId = useMemo(
		() =>
			query.error || !query.data ? NO_LINKS : indexLinkedSubagents(query.data),
		[query.data, query.error],
	);
	const children = useMemo(
		() =>
			byParentItemId.size === 0 ? NO_CHILDREN : [...byParentItemId.values()],
		[byParentItemId],
	);
	const manage = useCallback(
		async (
			mutation: LinkedMutation,
			child: LinkedSubagent,
		): Promise<boolean> => {
			try {
				await mutation.mutateAsync({
					workspaceId,
					parentSessionId: child.parentSessionId,
					childSessionId: child.childSessionId,
				});
			} catch {
				return false;
			}
			void refetchRef.current().catch(() => undefined);
			return true;
		},
		[workspaceId],
	);
	const archive = useCallback(
		(child: LinkedSubagent) => manage(archiveMutation, child),
		[archiveMutation, manage],
	);
	const detach = useCallback(
		(child: LinkedSubagent) => manage(detachMutation, child),
		[detachMutation, manage],
	);
	const stop = useCallback(
		async (child: LinkedSubagent): Promise<boolean> => {
			if (child.archived === true) return false;
			try {
				await stopMutation.mutateAsync({
					workspaceId,
					childSessionId: child.childSessionId,
				});
			} catch {
				return false;
			}
			void refetchRef.current().catch(() => undefined);
			return true;
		},
		[stopMutation, workspaceId],
	);
	return {
		byParentItemId,
		children,
		supported: !query.error,
		archive,
		detach,
		stop,
	};
}
