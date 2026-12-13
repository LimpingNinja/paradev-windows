import { strict as assert } from "node:assert";

export type CheckStatus = "pass" | "fail" | "skip" | "expected-failure";

export type CheckResult = {
	phase: string;
	name: string;
	status: CheckStatus;
	detail: string;
	durationMs: number;
};

export type Evidence = {
	generatedAt: string;
	home: string;
	scratch: string;
	runtimes: { label: string; path: string; version: string | null }[];
	artifact: { id: string; version: string; digest: string } | null;
	checks: CheckResult[];
	summary: Record<CheckStatus, number>;
};

function describe(error: unknown): string {
	if (error instanceof Error) {
		const code = (error as { code?: unknown }).code;
		return typeof code === "string"
			? `[${code}] ${error.message}`
			: error.message;
	}
	return String(error);
}

export class Checker {
	readonly results: CheckResult[] = [];
	constructor(private readonly phase: string) {}

	private record(
		name: string,
		status: CheckStatus,
		detail: string,
		started: number,
	): void {
		this.results.push({
			phase: this.phase,
			name,
			status,
			detail: detail.slice(0, 2000),
			durationMs: Math.round(Date.now() - started),
		});
		const mark =
			status === "pass"
				? "PASS"
				: status === "fail"
					? "FAIL"
					: status === "skip"
						? "SKIP"
						: "XFAIL";
		console.log(`[${this.phase}] ${mark} ${name} - ${detail.slice(0, 300)}`);
	}

	async check(
		name: string,
		run: () => Promise<string> | string,
	): Promise<void> {
		const started = Date.now();
		try {
			this.record(name, "pass", await run(), started);
		} catch (error) {
			this.record(name, "fail", describe(error), started);
		}
	}

	async expectFailure(
		name: string,
		run: () => Promise<unknown> | unknown,
		mustMention: string,
	): Promise<void> {
		const started = Date.now();
		try {
			await run();
			this.record(
				name,
				"fail",
				`expected a failure mentioning "${mustMention}", but the operation succeeded`,
				started,
			);
		} catch (error) {
			const detail = describe(error);
			if (detail.toLowerCase().includes(mustMention.toLowerCase())) {
				this.record(name, "expected-failure", detail, started);
			} else {
				this.record(
					name,
					"fail",
					`failed, but not as expected (wanted "${mustMention}"): ${detail}`,
					started,
				);
			}
		}
	}

	skip(name: string, reason: string): void {
		this.record(name, "skip", reason, Date.now());
	}
}

export { assert };

export async function waitUntil(
	what: string,
	predicate: () => boolean,
	timeoutMs = 15_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

export function summarize(results: CheckResult[]): Record<CheckStatus, number> {
	const summary: Record<CheckStatus, number> = {
		pass: 0,
		fail: 0,
		skip: 0,
		"expected-failure": 0,
	};
	for (const result of results) summary[result.status] += 1;
	return summary;
}
