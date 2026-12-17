import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import {
	listProviderCatalog,
	readProviderStore,
	resolveAppHomeDir,
} from "@superset/agent-setup";
import type {
	HarnessFactoryOptions,
	HarnessRegistry,
	ResolveAttachment,
} from "@superset/chat-runtime";
import type {
	ProviderCatalog,
	ProviderModelSurface,
} from "@superset/shared/chat-providers";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { HostDb } from "../../db";
import { hostAgentConfigs } from "../../db/schema";
import { getTerminalBaseEnv } from "../../terminal/env";
import { reconcileProviderConfigs } from "../../trpc/router/settings/agent-configs";
import type { UsageAccount } from "../../trpc/router/usage/types";
import type { ChatAgentBridge } from "../chatAgentBridge";
import { packageAdapter, queryPackage } from "./adapter";
import { ProviderRegistry } from "./registry";
import {
	cliRevisionOf,
	providerCliPresence,
	resolveProviderCli,
} from "./windowsCli";

const MODELS_TTL_MS = 60_000;
const QUOTA_TTL_MS = 60_000;

type Cached<T> = { at: number; value: T };
type State = {
	registry: ProviderRegistry;
	expires: number;
	models: Map<string, Cached<ProviderCatalog>>;
	modelsPending: Map<string, Promise<ProviderCatalog | undefined>>;
	quota: Map<string, Cached<UsageAccount[]>>;
	quotaPending: Map<string, Promise<UsageAccount[]>>;
};
const states = new WeakMap<HostDb, State>();

function launchPath(): string | undefined {
	try {
		return getTerminalBaseEnv().PATH ?? process.env.PATH;
	} catch {
		return undefined;
	}
}

function cliRevision(binary: string): string {
	return cliRevisionOf(
		resolveProviderCli(binary, launchPath() ?? process.env.PATH),
	);
}

function stateFor(db: HostDb): State {
	let state = states.get(db);
	if (!state) {
		const sandbox = process.env.SUPERSET_HOST_RUN_MODE === "sandbox";
		state = {
			registry: new ProviderRegistry({
				inactiveFile: sandbox
					? undefined
					: join(resolveAppHomeDir(), "providers", "inactive-descriptors.json"),
				cliPresence: (p) => {
					const pathEnv = launchPath();
					if (pathEnv === undefined) return undefined;
					return providerCliPresence(
						p.manifest.binary,
						p.manifest.engine.kind,
						pathEnv,
					);
				},
			}),
			expires: 0,
			models: new Map(),
			modelsPending: new Map(),
			quota: new Map(),
			quotaPending: new Map(),
		};
		states.set(db, state);
	}
	return state;
}

function registry(db: HostDb, force = false) {
	const state = stateFor(db);
	if (force || state.expires <= Date.now()) {
		state.expires = Date.now() + 1500;
		const sandbox = process.env.SUPERSET_HOST_RUN_MODE === "sandbox";
		const installed = sandbox ? [] : readProviderStore();
		const catalog = sandbox ? [] : listProviderCatalog();
		if (state.registry.apply(installed, catalog) && installed.length) {
			reconcileProviderConfigs(
				db,
				state.registry.snapshot.providers.filter(
					(p) => p.source === "installed" && p.state === "ready",
				),
			);
		}
	}
	return state.registry;
}
export function launchRegistry(
	db: HostDb,
	resolveAttachment: ResolveAttachment,
	agents: ChatAgentBridge | undefined,
	builtins: HarnessRegistry,
) {
	return registry(db, true).bind(
		builtins,
		(p) => (o) => packageAdapter(db, p, o, resolveAttachment, agents),
	);
}
export function refreshProviders(db: HostDb) {
	registry(db, true);
}
export function providerSnapshot(db: HostDb) {
	return registry(db).snapshot;
}
export function providerForPreset(db: HostDb, id: string) {
	return providerSnapshot(db).providers.find(
		(p) => p.id === id && p.state === "ready",
	);
}
export function providerForHarness(db: HostDb, harness: string) {
	return providerSnapshot(db).providers.find(
		(p) => p.harness === harness && p.source !== "catalog",
	);
}

const choice = z.object({
	id: z.string().min(1).max(512),
	label: z.string().max(512),
});
const modelSchema = choice.extend({
	description: z.string().max(4096).optional(),
	facets: z
		.array(z.object({ role: z.string().max(80), value: z.string().max(512) }))
		.max(16)
		.optional(),
	efforts: z
		.array(choice.extend({ model: z.string().max(512).optional() }))
		.max(100)
		.optional(),
	supportsImages: z.boolean().optional(),
});
const catalogSchema = z.object({
	availability: z.enum(["reported", "unknown"]),
	models: z.array(modelSchema).max(5000),
	defaultModel: z.string().optional(),
	defaultEffort: z.string().optional(),
});

type ModelDiscoveryOptions = HarnessFactoryOptions & {
	surface?: ProviderModelSurface;
};

async function loadProviderModels(
	db: HostDb,
	o: ModelDiscoveryOptions,
): Promise<ProviderCatalog | undefined> {
	const entry = registry(db).active.get(o.harness);
	if (!entry) return;
	const m = entry.manifest;
	const fallback: ProviderCatalog = {
		models: m.models ?? [],
		availability: "unknown",
	};
	if (!m.capabilities.includes("models")) return fallback;
	const discovery: HarnessFactoryOptions = {
		...o,
		sessionId: o.sessionId.startsWith("model-discovery-")
			? o.sessionId
			: `model-discovery-${m.harness}`,
	};
	try {
		if (m.engine.kind === "acp") {
			const adapter = packageAdapter(db, entry, discovery, async () => null);
			try {
				const options = await adapter.discoverModels?.(discovery.cwd);
				const models = options?.find((v) => v.category === "model");
				return models?.options.length
					? {
							models: models.options,
							availability: "reported",
							defaultModel: models.currentValue,
						}
					: fallback;
			} finally {
				await adapter.dispose().catch(() => undefined);
			}
		}
		const result = catalogSchema.safeParse(
			await queryPackage(db, entry, "models", discovery, {
				surface: o.surface ?? "chat",
			}),
		);
		return result.success && result.data.models.length ? result.data : fallback;
	} catch {
		return fallback;
	}
}

export async function providerModels(
	db: HostDb,
	o: ModelDiscoveryOptions,
): Promise<ProviderCatalog | undefined> {
	const state = stateFor(db);
	const entry = registry(db).active.get(o.harness);
	if (!entry) return loadProviderModels(db, o);
	const key = [
		o.harness,
		o.surface ?? "chat",
		entry.digest,
		entry.manifest.version,
		state.registry.snapshot.revision,
		o.agentConfigId ?? "",
		o.scopeId ?? "",
		o.cwd,
		cliRevision(entry.manifest.binary),
	].join("\n");
	const hit = state.models.get(key);
	if (hit && Date.now() - hit.at < MODELS_TTL_MS) return hit.value;
	const pending = state.modelsPending.get(key);
	if (pending) return pending;
	const work = loadProviderModels(db, o)
		.then((catalog) => {
			if (catalog?.availability === "reported" && catalog.models.length)
				state.models.set(key, { at: Date.now(), value: catalog });
			else if (hit) return hit.value;
			return catalog;
		})
		.catch(() => hit?.value)
		.finally(() => state.modelsPending.delete(key));
	state.modelsPending.set(key, work);
	return work;
}
const accountSchema = z.object({
	credentialKind: z.enum(["subscription", "api_key"]),
	accountKey: z.string().min(1).max(1024),
	quotaIdentity: z.string().nullable().optional(),
	sourceLabel: z.string(),
	label: z.string().nullable().optional(),
	email: z.string().nullable(),
	plan: z.string().nullable(),
	status: z.enum([
		"ok",
		"token_expired",
		"token_stale",
		"unavailable",
		"signed_out",
	]),
	statusDetail: z.string().nullable(),
	windows: z
		.array(
			z.object({
				id: z.string(),
				label: z.string(),
				usedPercent: z.number(),
				resetsAt: z.coerce.date().nullable(),
			}),
		)
		.max(100),
	isDefault: z.boolean(),
	fetchedAt: z.coerce.date(),
});

export type ProviderConfigScope = {
	id: string;
	label: string;
	revision: string;
};

export function providerConfigScopes(
	db: HostDb,
	presetId: string,
): ProviderConfigScope[] {
	try {
		return db
			.select()
			.from(hostAgentConfigs)
			.where(eq(hostAgentConfigs.presetId, presetId))
			.orderBy(asc(hostAgentConfigs.displayOrder))
			.all()
			.slice(0, 16)
			.map((row) => ({
				id: row.id,
				label: row.label,
				revision: createHash("sha256")
					.update(JSON.stringify([row.command, row.argsJson, row.envJson]))
					.digest("hex"),
			}));
	} catch {
		return [];
	}
}

export function mergeScopedQuotaAccounts(
	groups: readonly {
		configId?: string;
		accounts: readonly UsageAccount[];
	}[],
): UsageAccount[] {
	const merged: UsageAccount[] = [];
	const identities = new Set<string>();
	const keys = new Set<string>();
	for (const group of groups) {
		for (const account of group.accounts) {
			const identity = account.quotaIdentity
				? [account.agent, "quota", account.quotaIdentity].join("\n")
				: [
						account.agent,
						"profile",
						group.configId ?? "",
						account.accountKey,
					].join("\n");
			if (identities.has(identity)) continue;
			identities.add(identity);
			let accountKey = account.accountKey;
			if (keys.has(`${account.agent}\n${accountKey}`)) {
				accountKey = `${accountKey}@${group.configId ?? merged.length}`;
			}
			keys.add(`${account.agent}\n${accountKey}`);
			merged.push({ ...account, accountKey });
		}
	}
	return merged;
}

function quotaEntries(db: HostDb, ids?: string[]) {
	return [...registry(db).active.values()]
		.filter(
			({ manifest: m }) =>
				m.engine.kind === "worker" &&
				m.capabilities.includes("quota") &&
				m.access.includes("usage") &&
				(!ids || ids.includes(m.id)),
		)
		.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
}

export async function loadWithLastKnown(
	cache: Map<string, Cached<UsageAccount[]>>,
	key: string,
	forceRefresh: boolean,
	load: () => Promise<UsageAccount[]>,
	now: () => number = Date.now,
): Promise<UsageAccount[]> {
	const hit = cache.get(key);
	if (!forceRefresh && hit && now() - hit.at < QUOTA_TTL_MS) return hit.value;
	try {
		const value = await load();
		cache.set(key, { at: now(), value });
		while (cache.size > 256) {
			const oldest = cache.keys().next().value;
			if (oldest === undefined) break;
			cache.delete(oldest);
		}
		return value;
	} catch {
		return hit?.value ?? [];
	}
}

async function loadProviderQuota(
	db: HostDb,
	state: State,
	forceRefresh: boolean,
	ids?: string[],
): Promise<UsageAccount[]> {
	const jobs = quotaEntries(db, ids).flatMap((entry) => {
		const scopes = providerConfigScopes(db, entry.manifest.id);
		const list: (ProviderConfigScope | undefined)[] = scopes.length
			? scopes
			: [undefined];
		return list.map((scope) => ({ entry, scope }));
	});
	const groups = await Promise.all(
		jobs.map(async ({ entry, scope }) => {
			const m = entry.manifest;
			const scopeKey = [
				m.id,
				m.publisher,
				entry.digest,
				m.version,
				scope?.id ?? "",
				scope?.revision ?? "",
				cliRevision(m.binary),
			].join("\n");
			const accounts = await loadWithLastKnown(
				state.quota,
				scopeKey,
				forceRefresh,
				async () => {
					const parsed = z
						.array(accountSchema)
						.max(100)
						.parse(
							await queryPackage(
								db,
								entry,
								"quota",
								scope
									? {
											sessionId: "model-discovery-quota",
											scopeId: "",
											harness: m.harness,
											cwd: homedir(),
											agentConfigId: scope.id,
										}
									: undefined,
							),
						);
					return parsed.map((a) => ({
						...a,
						agent: m.id as UsageAccount["agent"],
						label: a.label ?? scope?.label ?? null,
						selection: null,
						creditsBalance: null,
						extraUsage: null,
					}));
				},
			);
			return { configId: scope?.id, accounts };
		}),
	);
	return mergeScopedQuotaAccounts(groups);
}

export async function providerQuota(
	db: HostDb,
	ids?: string[],
	options?: { forceRefresh?: boolean },
): Promise<UsageAccount[]> {
	const state = stateFor(db);
	const reg = registry(db);
	const relevant = quotaEntries(db, ids);
	const key = [
		[...(ids ?? [])].sort().join(","),
		reg.snapshot.revision,
		...relevant.map((e) =>
			[
				`${e.manifest.id}@${e.digest}:${cliRevision(e.manifest.binary)}`,
				...providerConfigScopes(db, e.manifest.id).map(
					(s) => `${s.id}:${s.revision}`,
				),
			].join("|"),
		),
	].join("\n");
	const pending = state.quotaPending.get(key);
	if (pending) return pending;
	const work = loadProviderQuota(
		db,
		state,
		options?.forceRefresh ?? false,
		ids,
	).finally(() => state.quotaPending.delete(key));
	state.quotaPending.set(key, work);
	return work;
}
