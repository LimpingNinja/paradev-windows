/**
 * Programmable, vendor-neutral extension points for the shared ACP adapter.
 *
 * A plain ACP agent needs none of these. An extended ACP provider (a worker
 * that owns its ACP connection through this adapter) supplies hooks for the
 * behavior ACP does not standardize: vendor `_meta` keys on session updates,
 * config options and tool calls, mid-turn prompt injection, per-model
 * capabilities and exact model ids. A failed metadata hook omits its data.
 * A failed strict selection check blocks dispatch.
 */

/** A child (subagent) lifecycle event a hook read from a session update. */
export type AcpChildEvent =
	| {
			kind: "started";
			/** Host-scoped child id; the hook namespaces its vendor ids. */
			childId: string;
			title?: string;
			task?: string;
			/** Already-namespaced id of a parent child, for nested children. */
			parentChildId?: string;
	  }
	| {
			kind: "completed";
			childId: string;
			success: boolean;
			summary?: string;
	  }
	| {
			kind: "activity";
			/** The child this update belongs to; routed to its stream. */
			childId: string;
	  };

export type AcpHooks = {
	/** Require exact, provider-confirmed selections before sending a prompt. */
	strictSelections?: { requiresEffort: (modelId: string) => boolean };
	modelFacets?: (option: {
		value: string;
		name: string;
		_meta?: unknown;
	}) => { role: string; value: string }[] | undefined;
	/**
	 * The agent accepts `session/prompt` while a turn runs and answers every
	 * injected prompt together at turn end. Read from the `initialize`
	 * capabilities. Steering then returns at once instead of waiting for a
	 * turn that would block further steering.
	 */
	midTurnPrompts?: (agentCapabilities: Record<string, unknown>) => boolean;
	/**
	 * Reads a child started, completed or activity event from one raw
	 * `session/update` payload (typically its `_meta`). Return undefined to
	 * let the update take the normal path. A started or completed event
	 * consumes the update; an activity event consumes it only when the child
	 * is known, so updates for a child this adapter never saw start are not
	 * swallowed.
	 */
	childEvent?: (update: Record<string, unknown>) => AcpChildEvent | undefined;
	/**
	 * Image support for one model value in a `model` config option, from the
	 * value's `_meta`. Undefined leaves the agent-wide `promptCapabilities`
	 * answer in force; false sends images as linked files on that model.
	 */
	modelSupportsImages?: (option: {
		value?: string;
		_meta?: unknown;
	}) => boolean | undefined;
	/** Fallback approval title when a permission request names none. */
	approvalTitle?: (toolCall: unknown) => string | undefined;
	/** Tool name for a tool call update that carries none of its own. */
	toolName?: (update: unknown) => string | undefined;
	/**
	 * This wanted model id names an exact choice (for example a paired-model
	 * id) and must never fuzzy-match a near namesake at session start.
	 */
	exactStartOption?: (id: string) => boolean;
};
