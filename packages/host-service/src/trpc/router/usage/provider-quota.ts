import type { HostDb } from "../../../db";
import type {
	UsageAccount,
	UsageAccountStatus,
	UsageQuotaWindow,
} from "./types";

export type ProviderUsageAccount = Omit<UsageAccount, "agent"> & {
	agent: string;
};

export interface ProviderQuotaRegistry {
	providerQuota(db: HostDb, ids?: string[]): Promise<unknown>;
	providerSnapshot?(db: HostDb): {
		providers: readonly {
			id: string;
			harness: string;
			source: string;
		}[];
	};
}

let registryPromise: Promise<ProviderQuotaRegistry | undefined> | undefined;

export function loadProviderQuotaRegistry(): Promise<
	ProviderQuotaRegistry | undefined
> {
	registryPromise ??= (async () => {
		try {
			const loaded: unknown = await import(
				"../../../chat-v3/providers/index.ts"
			);
			const candidate = loaded as Partial<ProviderQuotaRegistry>;
			if (typeof candidate.providerQuota !== "function") return undefined;
			return candidate as ProviderQuotaRegistry;
		} catch {
			registryPromise = undefined;
			return undefined;
		}
	})();
	return registryPromise;
}

const STATUSES: readonly UsageAccountStatus[] = [
	"ok",
	"token_expired",
	"token_stale",
	"unavailable",
	"signed_out",
];

function toDate(value: unknown): Date | undefined {
	if (value instanceof Date)
		return Number.isNaN(value.getTime()) ? undefined : value;
	if (typeof value === "string" || typeof value === "number") {
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? undefined : date;
	}
	return undefined;
}

function normalizeWindow(raw: unknown): UsageQuotaWindow | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const window = raw as Record<string, unknown>;
	if (
		typeof window.id !== "string" ||
		!window.id ||
		typeof window.label !== "string" ||
		!window.label ||
		typeof window.usedPercent !== "number" ||
		!Number.isFinite(window.usedPercent)
	)
		return undefined;
	return {
		id: window.id,
		label: window.label,
		usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
		resetsAt: toDate(window.resetsAt) ?? null,
	};
}

export function normalizeProviderAccounts(
	raw: unknown,
	allowedAgents?: ReadonlySet<string>,
): ProviderUsageAccount[] {
	if (!Array.isArray(raw)) return [];
	const accounts: ProviderUsageAccount[] = [];
	for (const entry of raw.slice(0, 200)) {
		if (typeof entry !== "object" || entry === null) continue;
		const account = entry as Record<string, unknown>;
		if (
			typeof account.agent !== "string" ||
			!account.agent ||
			typeof account.accountKey !== "string" ||
			!account.accountKey ||
			(account.credentialKind !== "subscription" &&
				account.credentialKind !== "api_key") ||
			typeof account.sourceLabel !== "string" ||
			!STATUSES.includes(account.status as UsageAccountStatus)
		)
			continue;
		if (allowedAgents?.size && !allowedAgents.has(account.agent)) continue;
		const fetchedAt = toDate(account.fetchedAt);
		if (!fetchedAt) continue;
		accounts.push({
			agent: account.agent,
			credentialKind: account.credentialKind,
			accountKey: account.accountKey,
			quotaIdentity:
				typeof account.quotaIdentity === "string"
					? account.quotaIdentity
					: null,
			sourceLabel: account.sourceLabel,
			label: typeof account.label === "string" ? account.label : null,
			email: typeof account.email === "string" ? account.email : null,
			plan: typeof account.plan === "string" ? account.plan : null,
			status: account.status as UsageAccountStatus,
			statusDetail:
				typeof account.statusDetail === "string" ? account.statusDetail : null,
			windows: Array.isArray(account.windows)
				? account.windows
						.map(normalizeWindow)
						.filter(
							(window): window is UsageQuotaWindow => window !== undefined,
						)
						.slice(0, 64)
				: [],
			creditsBalance:
				typeof account.creditsBalance === "number" &&
				Number.isFinite(account.creditsBalance)
					? account.creditsBalance
					: null,
			extraUsage:
				typeof account.extraUsage === "object" &&
				account.extraUsage !== null &&
				typeof (account.extraUsage as Record<string, unknown>).usedCents ===
					"number" &&
				typeof (account.extraUsage as Record<string, unknown>).limitCents ===
					"number"
					? (account.extraUsage as {
							usedCents: number;
							limitCents: number;
						})
					: null,
			selection: null,
			isDefault: false,
			fetchedAt,
		});
	}
	return accounts;
}

export function mergeProviderAccounts(
	base: readonly UsageAccount[],
	dynamic: readonly ProviderUsageAccount[],
): UsageAccount[] {
	const seen = new Set(
		base.map((account) => `${account.agent}\n${account.accountKey}`),
	);
	const merged = [...base];
	for (const account of dynamic) {
		const key = `${account.agent}\n${account.accountKey}`;
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(account as UsageAccount);
	}
	return merged;
}

function installedAgents(
	registry: ProviderQuotaRegistry,
	db: HostDb,
): ReadonlySet<string> | undefined {
	if (!registry.providerSnapshot) return undefined;
	try {
		const allowed = new Set<string>();
		for (const provider of registry.providerSnapshot(db).providers) {
			if (provider.source !== "installed") continue;
			allowed.add(provider.id);
			allowed.add(provider.harness);
		}
		return allowed;
	} catch {
		return undefined;
	}
}

export async function fetchProviderAccounts(
	db: HostDb,
	registry?: ProviderQuotaRegistry,
	ids?: string[],
): Promise<ProviderUsageAccount[]> {
	const active = registry ?? (await loadProviderQuotaRegistry());
	if (!active) return [];
	const raw = await active.providerQuota(db, ids);
	return normalizeProviderAccounts(raw, installedAgents(active, db));
}

const readers = new WeakMap<HostDb, () => Promise<UsageAccount[]>>();

export function providerQuotaReader(
	db: HostDb,
	registry?: ProviderQuotaRegistry,
): () => Promise<UsageAccount[]> {
	const existing = readers.get(db);
	if (existing) return existing;
	const reader = async () =>
		(await fetchProviderAccounts(db, registry)) as UsageAccount[];
	readers.set(db, reader);
	return reader;
}
