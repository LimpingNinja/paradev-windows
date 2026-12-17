import { workspaceTrpc } from "@superset/workspace-client";
import { useEffect, useMemo, useRef } from "react";
import {
	indexLinkedSubagents,
	type LinkedSubagent,
} from "../../utils/linkedSubagents";

interface LinkedListQuery {
	data: readonly unknown[] | undefined;
	error: unknown;
	refetch: () => Promise<unknown>;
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
	};
}

// The host router gains `subagents` with cross-provider children. A host
// from before it answers with an error, which this hook reads as no links.
const linkedTrpc = workspaceTrpc as unknown as LinkedSubagentsClient;

const NO_LINKS: ReadonlyMap<string, LinkedSubagent> = new Map();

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
	supported: boolean;
} {
	const query = linkedTrpc.subagents.list.useQuery(
		{ workspaceId, parentSessionId },
		{
			enabled: enabled && workspaceId !== "" && parentSessionId !== "",
			retry: false,
			staleTime: 0,
		},
	);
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
	return { byParentItemId, supported: !query.error };
}
