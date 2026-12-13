/** Structural copies of the host usage shapes, so the bundled worker needs no host-service import. */
export interface UsageQuotaWindow {
	id: string;
	label: string;
	usedPercent: number;
	resetsAt: Date | null;
}

export type UsageAccountStatus =
	| "ok"
	| "token_expired"
	| "token_stale"
	| "unavailable"
	| "signed_out";

export interface UsageAccount {
	agent: "devin";
	credentialKind: "subscription" | "api_key";
	accountKey: string;
	quotaIdentity?: string | null;
	sourceLabel: string;
	label?: string | null;
	email: string | null;
	plan: string | null;
	status: UsageAccountStatus;
	statusDetail: string | null;
	windows: UsageQuotaWindow[];
	creditsBalance: number | null;
	extraUsage: { usedCents: number; limitCents: number } | null;
	selection: string | null;
	isDefault: boolean;
	fetchedAt: Date;
}

export interface UsageLogEntry {
	agent: "devin";
	model: string;
	timestampMs: number;
	cwd: string | null;
	sessionId: string;
	uncachedInput: number;
	cachedInput: number;
	cacheWrite5m: number;
	cacheWrite1h: number;
	output: number;
	reasoningOutput: number;
	costUsd?: number;
}
