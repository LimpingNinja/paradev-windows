import { expect, test } from "bun:test";
import { cliChatProviders } from "@superset/chat/core";
import { quotaInput, requestedCliReaders } from "./cli-quota";
import { fetchDevinAccounts, parseDevinStatus } from "./quota-devin";

const identity = { email: "a@b.test", teamId: "abc" };
const now = 1_000_000;

function cache(...plan: number[]) {
	const payload = Buffer.from([
		0x2a,
		3,
		...Buffer.from(identity.teamId),
		0x3a,
		8,
		...Buffer.from(identity.email),
		0x6a,
		plan.length,
		...plan,
	]);
	return {
		version: 1,
		fetched_at_secs: now / 1000,
		payload: payload.toString("base64"),
	};
}

const daily = [0x70, 100, 0x88, 1, 0xd0, 0xf];
const weekly = [0x78, 30, 0x90, 1, 0xb8, 0x17];

test("Devin reports percentages remaining and Unix reset seconds", () => {
	expect(parseDevinStatus(cache(...daily, ...weekly), identity, now)).toEqual({
		fetchedAt: new Date(now),
		windows: [
			{
				id: "daily",
				label: "Daily",
				usedPercent: 0,
				resetsAt: new Date(2_000_000),
			},
			{
				id: "weekly",
				label: "Weekly",
				usedPercent: 70,
				resetsAt: new Date(3_000_000),
			},
		],
	});
});

test("Devin hides a plan's suppressed daily limit and preserves exhausted weekly usage", () => {
	const snapshot = cache(0x0a, 3, 0xa0, 2, 1, ...daily, ...weekly.slice(2));
	expect(parseDevinStatus(snapshot, identity, now)?.windows).toEqual([
		{
			id: "weekly",
			label: "Weekly",
			usedPercent: 100,
			resetsAt: new Date(3_000_000),
		},
	]);
});

test("a different Devin login or team cannot inherit a cached quota", () => {
	const snapshot = cache(...daily);
	expect(parseDevinStatus(snapshot, { email: "other@b.test" }, now)).toBeNull();
	expect(
		parseDevinStatus(snapshot, { ...identity, teamId: "def" }, now),
	).toBeNull();
});

test("Devin rejects future snapshots and out-of-range percentages", () => {
	expect(parseDevinStatus(cache(...daily), identity, now - 1)).toBeNull();
	expect(
		parseDevinStatus(cache(0x70, 101, ...daily.slice(2)), identity, now)
			?.windows,
	).toEqual([]);
});

test("Devin rejects stale and incomplete snapshots", () => {
	expect(parseDevinStatus(cache(...daily), identity, now + 700_000)).toBeNull();
	expect(
		parseDevinStatus(cache(...daily, 0x90, 1, 0x80), identity, now),
	).toBeNull();
});

test("reads Devin quota through its own legacy flag and the shared flag", () => {
	const provider = cliChatProviders.find((entry) => entry.agent === "devin");
	expect(provider?.label).toBe("Devin");
	expect(provider?.legacyFlag).toBe("includeDevin");
	expect(requestedCliReaders(quotaInput.parse({ includeDevin: true }))).toEqual(
		[fetchDevinAccounts],
	);
	expect(
		requestedCliReaders(quotaInput.parse({ includeCliAgents: true })),
	).toContain(fetchDevinAccounts);
	expect(requestedCliReaders(undefined)).not.toContain(fetchDevinAccounts);
});
