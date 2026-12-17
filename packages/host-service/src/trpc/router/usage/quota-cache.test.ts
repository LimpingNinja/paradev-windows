import { expect, test } from "bun:test";
import type { UsageAccount } from "./types";
import { cachedAccounts, invalidateQuotaCache } from "./usage";

function account(key: string): UsageAccount {
	return { accountKey: key } as UsageAccount;
}

test("a failed refresh returns the last good accounts and retries next time", async () => {
	let calls = 0;
	let fail = false;
	const reader = async () => {
		calls++;
		if (fail) throw new Error("upstream 429");
		return [account(`k${calls}`)];
	};
	let now = 0;
	const clock = () => now;
	await expect(cachedAccounts(reader, false, clock)).resolves.toEqual([
		account("k1"),
	]);
	now += 6 * 60_000;
	fail = true;
	await expect(cachedAccounts(reader, false, clock)).resolves.toEqual([
		account("k1"),
	]);
	fail = false;
	await expect(cachedAccounts(reader, false, clock)).resolves.toEqual([
		account("k3"),
	]);
	expect(calls).toBe(3);
});

test("a late older response cannot overwrite a newer last good reading", async () => {
	let resolveOld: (value: UsageAccount[]) => void = () => {};
	let mode: "old" | "new" | "fail" = "old";
	const reader = () => {
		if (mode === "old")
			return new Promise<UsageAccount[]>((resolve) => {
				resolveOld = resolve;
			});
		if (mode === "fail") return Promise.reject(new Error("upstream 429"));
		return Promise.resolve([]);
	};
	const clock = () => 0;
	const oldRead = cachedAccounts(reader, true, clock);
	mode = "new";
	await expect(cachedAccounts(reader, true, clock)).resolves.toEqual([]);
	resolveOld([account("removed")]);
	await oldRead;
	mode = "fail";
	await expect(cachedAccounts(reader, true, clock)).resolves.toEqual([]);
});

test("invalidate prevents an in-flight reading from resurrecting after removal", async () => {
	let resolveOld: (value: UsageAccount[]) => void = () => {};
	let fail = false;
	const reader = () => {
		if (fail) return Promise.reject(new Error("upstream 429"));
		return new Promise<UsageAccount[]>((resolve) => {
			resolveOld = resolve;
		});
	};
	const clock = () => 0;
	const oldRead = cachedAccounts(reader, true, clock);
	invalidateQuotaCache();
	resolveOld([account("removed")]);
	await oldRead;
	fail = true;
	await expect(cachedAccounts(reader, true, clock)).rejects.toThrow(
		"upstream 429",
	);
});

test("a first failure with no last good reading propagates", async () => {
	const reader = async (): Promise<UsageAccount[]> => {
		throw new Error("offline");
	};
	await expect(cachedAccounts(reader, false, () => 0)).rejects.toThrow(
		"offline",
	);
});

test("an empty success replaces the last good reading", async () => {
	let value: UsageAccount[] = [account("gone")];
	const reader = async () => value;
	let now = 0;
	const clock = () => now;
	await expect(cachedAccounts(reader, false, clock)).resolves.toHaveLength(1);
	value = [];
	now += 6 * 60_000;
	await expect(cachedAccounts(reader, false, clock)).resolves.toEqual([]);
});
