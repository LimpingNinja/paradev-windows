import { chatStartModes, presetForChatHarness } from "@superset/chat/core";
import { AGENT_DEFAULT_MODE } from "@superset/chat/protocol";
import type { ChatRuntime } from "@superset/chat-runtime";
import { TRPCError } from "@trpc/server";
import type { HostDb } from "../../../db";
import {
	chatLaunchPresetId,
	resolveHostAgentConfig,
} from "../../../terminal-agents/agent-config";

/** 0 plan or read-only, 1 ask, 2 approve for me, 3 full access. */
export type ModeRank = 0 | 1 | 2 | 3;

/** A provider author's own statement of what a custom start mode may do. */
export type PermissionLevel = "read-only" | "ask" | "auto" | "full";

export type SubagentProviderMode = {
	id: string;
	fullAccess?: boolean;
	permissionLevel?: PermissionLevel;
};

/**
 * The mode slice of one ready host provider. Structurally accepts the
 * `ProviderDescriptor` a provider snapshot publishes, so a host with dynamic
 * providers can inject its ready descriptors without this core importing them.
 */
export type SubagentProviderDescriptor = {
	/** The preset id sessions and configs name. */
	id: string;
	harness: string;
	/** Only `ready` (or an omitted state from a static list) is usable. */
	state?: string;
	startModes?: {
		modes: readonly SubagentProviderMode[];
		defaultModeId: string;
	};
};

export type SubagentProviders =
	| readonly SubagentProviderDescriptor[]
	| ((db: HostDb) => readonly SubagentProviderDescriptor[]);

export function resolveSubagentProviders(
	providers: SubagentProviders | undefined,
	db: HostDb,
): readonly SubagentProviderDescriptor[] {
	if (!providers) return [];
	return typeof providers === "function" ? providers(db) : providers;
}

type ModeSupport = {
	modes: readonly SubagentProviderMode[];
	defaultModeId: string;
};

/**
 * A ready injected descriptor is the installed provider's own statement, so
 * it replaces the built-in list for its preset — including having no start
 * modes, which then proves nothing and fails closed.
 */
function modeSupport(
	presetId: string | null,
	harness: string | null,
	providers: readonly SubagentProviderDescriptor[],
): ModeSupport | undefined {
	const ready = providers.filter(
		(provider) => provider.state === undefined || provider.state === "ready",
	);
	const dynamic =
		ready.find((provider) => provider.id === presetId) ??
		ready.find((provider) => provider.harness === harness);
	if (dynamic) return dynamic.startModes;
	return presetId ? chatStartModes(presetId) : undefined;
}

/** Native permission settings with known meanings, separator- and case-free. */
const NATIVE_RANKS: Record<string, ModeRank> = {
	plan: 0,
	readonly: 0,
	ask: 1,
	default: 1,
	onrequest: 1,
	untrusted: 1,
	workspacewrite: 1,
	acceptedits: 2,
	auto: 2,
	agent: 2,
	smart: 2,
	bypass: 3,
	bypasspermissions: 3,
	agentfullaccess: 3,
	fullaccess: 3,
	never: 3,
};

const DEFAULT_PREFERENCE = [
	"default",
	"ask",
	"onrequest",
	"workspacewrite",
	"plan",
	"readonly",
];

function normalizeModeId(modeId: string): string {
	return modeId.toLowerCase().replace(/[-_]/g, "");
}

export function classifyMode(
	modeId: string,
	fullAccess = false,
): ModeRank | null {
	if (fullAccess) return 3;
	return NATIVE_RANKS[normalizeModeId(modeId)] ?? null;
}

const LEVEL_RANKS: Record<string, ModeRank> = {
	"read-only": 0,
	ask: 1,
	auto: 2,
	full: 3,
};

/**
 * One advertised mode's effective rank. `fullAccess` overrides a declared
 * level, and a declared level can raise a mode but never lower a native
 * setting this host already knows is stronger.
 */
export function modeRank(mode: SubagentProviderMode): ModeRank | null {
	if (mode.fullAccess === true) return 3;
	const known = classifyMode(mode.id);
	const declared =
		typeof mode.permissionLevel === "string"
			? (LEVEL_RANKS[mode.permissionLevel] ?? null)
			: null;
	if (known === null) return declared;
	if (declared === null) return known;
	return Math.max(known, declared) as ModeRank;
}

function rankIn(
	modes: readonly SubagentProviderMode[] | undefined,
	modeId: string,
): ModeRank | null {
	const entry = modes?.find((mode) => mode.id === modeId);
	if (entry) return modeRank(entry);
	return classifyMode(modeId);
}

export function presetIdForSession(
	db: HostDb,
	session: { harness: string; agentConfigId: string | null },
	providers: readonly SubagentProviderDescriptor[] = [],
): string | null {
	const config = session.agentConfigId
		? resolveHostAgentConfig(db, session.agentConfigId)
		: null;
	if (config) return chatLaunchPresetId(config);
	const dynamic = providers.find(
		(provider) => provider.harness === session.harness,
	);
	if (dynamic) return dynamic.id;
	return presetForChatHarness(session.harness) ?? null;
}

export function sessionModeRank(
	db: HostDb,
	chat: ChatRuntime,
	sessionId: string,
	providers: readonly SubagentProviderDescriptor[] = [],
): ModeRank | null {
	const state = chat.live.get(sessionId)?.state;
	if (
		!state?.modeId ||
		state.status === "starting" ||
		state.status === "dead" ||
		state.modeId === AGENT_DEFAULT_MODE
	)
		return null;
	const row = chat.sessions.get(sessionId);
	if (!row) return null;
	const presetId = presetIdForSession(db, row, providers);
	const support = modeSupport(presetId, row.harness, providers);
	return rankIn(support?.modes, state.modeId);
}

export { sessionModeRank as parentModeRank };

export function requireParentCeiling(rank: ModeRank | null): ModeRank {
	if (rank === null)
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message:
				"The parent has no confirmed permission mode. Wait for the parent to start and check its mode before delegating.",
		});
	return rank;
}

/**
 * The one mode a child starts in. An asked-for mode must be a classified chat
 * mode at or below the parent; no ask means the safest working mode at or
 * below the parent, never the harness default, which is full access for
 * several providers. A mode whose native setting this list does not know
 * proves nothing and cannot be used.
 */
export function resolveChildMode(input: {
	presetId: string | null;
	harness?: string | null;
	agentLabel: string;
	requestedMode: string | undefined;
	parentRank: ModeRank | null;
	providers?: readonly SubagentProviderDescriptor[];
}): string {
	const support = modeSupport(
		input.presetId,
		input.harness ?? null,
		input.providers ?? [],
	);
	if (!support)
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: `Cannot start a subagent on ${input.agentLabel}: this host has no classified chat modes for it, so a safe start mode cannot be proven.`,
		});
	const ceiling = requireParentCeiling(input.parentRank);
	const ranked = support.modes.flatMap((mode) => {
		const rank = modeRank(mode);
		return rank === null ? [] : [{ id: mode.id, rank }];
	});

	const requested =
		input.requestedMode === AGENT_DEFAULT_MODE
			? undefined
			: input.requestedMode;
	if (requested !== undefined) {
		const chosen = ranked.find((mode) => mode.id === requested);
		if (!chosen)
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: support.modes.some((mode) => mode.id === requested)
					? `Launch mode "${requested}" for ${input.agentLabel} has no proven permission level, so a subagent cannot start in it.`
					: `Unsupported launch mode "${requested}" for ${input.agentLabel}. Choose one of: ${support.modes.map((mode) => mode.id).join(", ")}.`,
			});
		if (chosen.rank > ceiling)
			throw new TRPCError({
				code: "FORBIDDEN",
				message: `Launch mode "${requested}" would give the subagent more auto-approval than its parent session runs with. Raise the parent session's mode first, or choose a lower mode.`,
			});
		return chosen.id;
	}

	const cap = Math.min(ceiling, 1) as ModeRank;
	const eligible = ranked.filter((mode) => mode.rank <= cap);
	if (eligible.length === 0)
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `No start mode for ${input.agentLabel} is at or below the parent session's permission level, so the subagent was not started.`,
		});
	const preference = (id: string) => {
		const index = DEFAULT_PREFERENCE.indexOf(normalizeModeId(id));
		return index === -1 ? DEFAULT_PREFERENCE.length : index;
	};
	eligible.sort(
		(a, b) => b.rank - a.rank || preference(a.id) - preference(b.id),
	);
	return eligible[0]?.id as string;
}
