import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePack, sha256Hex } from "./package";
import {
	acquireProviderLease,
	collectProviderGarbage,
	listProviderCatalog,
	listProviderLeases,
	manageProvider,
	providerStoreDir,
	readProviderStore,
	releaseProviderLease,
	stageProvider,
} from "./store";
import { makeProviderDir } from "./test-fixture";

let root: string;
let home: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "provider-store-"));
	home = path.join(root, "home");
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function makeProvider(
	overrides: Record<string, unknown> = {},
	worker?: string,
): string {
	return makeProviderDir(root, overrides, worker);
}

describe("stageProvider", () => {
	test("an unsigned package needs explicit local approval", async () => {
		const dir = makeProvider();
		await expect(stageProvider(dir, { home })).rejects.toMatchObject({
			code: "untrusted",
		});
		expect(listProviderCatalog(home)).toEqual([]);

		const staged = await stageProvider(dir, { home, trustLocal: true });
		expect(staged.enabled).toBe(false);
		expect(staged.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(staged.directory).toContain(
			path.join("providers", "packages", "example.studio"),
		);
		expect(readProviderStore(home)).toEqual([]);
		expect(listProviderCatalog(home).map((p) => p.digest)).toEqual([
			staged.digest,
		]);
	});

	test("staging the same contents again keeps one immutable version", async () => {
		const dir = makeProvider();
		const first = await stageProvider(dir, { home, trustLocal: true });
		const second = await stageProvider(dir, { home, trustLocal: true });
		expect(second).toEqual(first);
		expect(listProviderCatalog(home)).toHaveLength(1);
	});

	test("reserved and built-in identities are refused", async () => {
		await expect(
			stageProvider(
				makeProvider({
					id: "muse",
					harness: "muse-msp",
					publisher: "example",
				}),
				{ home, trustLocal: true },
			),
		).rejects.toMatchObject({ code: "reserved-identity" });
		await expect(
			stageProvider(makeProvider({ id: "claude", harness: "claude" }), {
				home,
				trustLocal: true,
			}),
		).rejects.toMatchObject({ code: "reserved-identity" });
	});

	test("built-in chat ids, harnesses, and terminal names are refused like the host", async () => {
		for (const overrides of [
			{ id: "agy", harness: "agy-worker", publisher: "paradev" },
			{ id: "pdev", harness: "pdev-worker", publisher: "paradev" },
			{ id: "other.studio", harness: "claude-acp", publisher: "other" },
			{ id: "other.studio", harness: "claude-code", publisher: "other" },
			{ id: "gemini", harness: "gemini-worker", publisher: "example" },
			{ id: "cursor-agent", harness: "cursor-worker", publisher: "example" },
		]) {
			await expect(
				stageProvider(makeProvider(overrides), { home, trustLocal: true }),
			).rejects.toMatchObject({ code: "reserved-identity" });
		}
		expect(listProviderCatalog(home)).toEqual([]);

		const firstParty = await stageProvider(
			makeProvider({
				id: "gemini",
				harness: "gemini-worker",
				publisher: "paradev",
			}),
			{ home, trustLocal: true },
		);
		expect(firstParty.manifest.id).toBe("gemini");
	});

	test("an invalid manifest is refused before anything is staged", async () => {
		const dir = makeProvider({ capabilities: [] });
		await expect(
			stageProvider(dir, { home, trustLocal: true }),
		).rejects.toMatchObject({ code: "invalid-manifest" });
		expect(fs.existsSync(providerStoreDir(home))).toBe(false);
	});
});

describe("manageProvider", () => {
	test("install, update, rollback, disable, and enable move the active pointer", async () => {
		const v1 = await stageProvider(makeProvider(), {
			home,
			trustLocal: true,
		});
		await manageProvider(
			{ id: v1.manifest.id, action: "install", digest: v1.digest },
			home,
		);
		expect(readProviderStore(home)).toMatchObject([
			{ digest: v1.digest, enabled: true },
		]);

		const v2 = await stageProvider(
			makeProvider({ version: "1.1.0" }, "export const v = 2;\n"),
			{ home, trustLocal: true },
		);
		await manageProvider(
			{ id: v2.manifest.id, action: "update", digest: v2.digest },
			home,
		);
		expect(readProviderStore(home)[0]?.digest).toBe(v2.digest);
		expect(fs.existsSync(path.join(v1.directory, "worker.mjs"))).toBe(true);

		await manageProvider(
			{ id: v1.manifest.id, action: "rollback", digest: v1.digest },
			home,
		);
		expect(readProviderStore(home)[0]?.digest).toBe(v1.digest);

		await manageProvider(
			{ id: v1.manifest.id, action: "rollback", digest: "" },
			home,
		);
		expect(readProviderStore(home)[0]?.digest).toBe(v2.digest);

		await expect(
			manageProvider(
				{ id: v1.manifest.id, action: "disable", digest: v1.digest },
				home,
			),
		).rejects.toMatchObject({ code: "conflict" });
		await manageProvider(
			{ id: v1.manifest.id, action: "disable", digest: v2.digest },
			home,
		);
		expect(readProviderStore(home)[0]?.enabled).toBe(false);
		await manageProvider(
			{ id: v1.manifest.id, action: "enable", digest: v2.digest },
			home,
		);
		expect(readProviderStore(home)[0]?.enabled).toBe(true);
	});

	test("a repeated explicit rollback stays on its target, and only an empty digest uses previous", async () => {
		const v1 = await stageProvider(makeProvider(), { home, trustLocal: true });
		await manageProvider(
			{
				id: v1.manifest.id,
				action: "install",
				digest: v1.digest,
				expectedActiveDigest: null,
			},
			home,
		);
		const v11 = await stageProvider(
			makeProvider({ version: "1.1.0" }, "export const v = 11;\n"),
			{ home, trustLocal: true },
		);
		await manageProvider(
			{
				id: v1.manifest.id,
				action: "update",
				digest: v11.digest,
				expectedActiveDigest: v1.digest,
			},
			home,
		);
		const rollback = {
			id: v1.manifest.id,
			action: "rollback" as const,
			digest: v1.digest,
			expectedActiveDigest: v11.digest,
		};
		await manageProvider(rollback, home);
		expect(readProviderStore(home)[0]?.manifest.version).toBe("1.0.0");
		await manageProvider(rollback, home);
		expect(readProviderStore(home)[0]?.manifest.version).toBe("1.0.0");

		await manageProvider(
			{ id: v1.manifest.id, action: "rollback", digest: "" },
			home,
		);
		expect(readProviderStore(home)[0]?.manifest.version).toBe("1.1.0");
	});

	test("a stale expected active digest refuses update, install, and disable", async () => {
		const v1 = await stageProvider(makeProvider(), { home, trustLocal: true });
		await expect(
			manageProvider(
				{
					id: v1.manifest.id,
					action: "install",
					digest: v1.digest,
					expectedActiveDigest: v1.digest,
				},
				home,
			),
		).rejects.toMatchObject({ code: "conflict" });
		await manageProvider(
			{
				id: v1.manifest.id,
				action: "install",
				digest: v1.digest,
				expectedActiveDigest: null,
			},
			home,
		);
		const v11 = await stageProvider(
			makeProvider({ version: "1.1.0" }, "export const v = 11;\n"),
			{ home, trustLocal: true },
		);
		const v12 = await stageProvider(
			makeProvider({ version: "1.2.0" }, "export const v = 12;\n"),
			{ home, trustLocal: true },
		);
		await manageProvider(
			{
				id: v1.manifest.id,
				action: "update",
				digest: v12.digest,
				expectedActiveDigest: v1.digest,
			},
			home,
		);
		await expect(
			manageProvider(
				{
					id: v1.manifest.id,
					action: "update",
					digest: v11.digest,
					expectedActiveDigest: v1.digest,
				},
				home,
			),
		).rejects.toMatchObject({ code: "conflict" });
		expect(readProviderStore(home)[0]?.manifest.version).toBe("1.2.0");
		await expect(
			manageProvider(
				{
					id: v1.manifest.id,
					action: "disable",
					digest: v12.digest,
					expectedActiveDigest: v1.digest,
				},
				home,
			),
		).rejects.toMatchObject({ code: "conflict" });
		expect(readProviderStore(home)[0]?.enabled).toBe(true);

		await manageProvider(
			{
				id: v1.manifest.id,
				action: "update",
				digest: v12.digest,
				expectedActiveDigest: v1.digest,
			},
			home,
		);
		expect(readProviderStore(home)[0]?.manifest.version).toBe("1.2.0");
	});

	test("a dead process lease is dropped, so removal and garbage collection finish", async () => {
		const v1 = await stageProvider(makeProvider(), { home, trustLocal: true });
		await manageProvider(
			{ id: v1.manifest.id, action: "install", digest: v1.digest },
			home,
		);
		const leases = path.join(home, "providers", "leases");
		fs.mkdirSync(leases, { recursive: true });
		const deadFile = path.join(leases, "dead.json");
		fs.writeFileSync(
			deadFile,
			JSON.stringify({
				leaseId: "dead",
				id: v1.manifest.id,
				digest: v1.digest,
				createdAt: new Date().toISOString(),
				pid: 999999,
			}),
		);
		const live = acquireProviderLease(v1.manifest.id, v1.digest, home);
		expect(listProviderLeases(home).map((l) => l.leaseId)).toEqual([
			live.leaseId,
		]);
		expect(fs.existsSync(deadFile)).toBe(false);
		releaseProviderLease(live.leaseId, home);

		fs.writeFileSync(
			deadFile,
			JSON.stringify({
				leaseId: "dead",
				id: v1.manifest.id,
				digest: v1.digest,
				createdAt: new Date().toISOString(),
				pid: 999999,
			}),
		);
		await manageProvider(
			{ id: v1.manifest.id, action: "remove", digest: v1.digest },
			home,
		);
		await collectProviderGarbage(home);
		expect(fs.existsSync(v1.directory)).toBe(false);
	});

	test("garbage collection keeps a fresh incoming staging folder and removes a stale one", async () => {
		const v1 = await stageProvider(makeProvider(), { home, trustLocal: true });
		const fresh = `${v1.directory}.incoming-4242-fresh`;
		const stale = `${v1.directory}.incoming-4242-stale`;
		for (const dir of [fresh, stale]) {
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, "worker.mjs"), "partial");
		}
		const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
		fs.utimesSync(stale, twoHoursAgo, twoHoursAgo);
		await collectProviderGarbage(home);
		expect(fs.existsSync(fresh)).toBe(true);
		expect(fs.existsSync(stale)).toBe(false);
		expect(fs.existsSync(v1.directory)).toBe(true);
	});

	test("installing an unstaged digest fails and keeps the active version", async () => {
		const v1 = await stageProvider(makeProvider(), {
			home,
			trustLocal: true,
		});
		await manageProvider(
			{ id: v1.manifest.id, action: "install", digest: v1.digest },
			home,
		);
		await expect(
			manageProvider(
				{
					id: v1.manifest.id,
					action: "update",
					digest: `sha256:${"0".repeat(64)}`,
				},
				home,
			),
		).rejects.toMatchObject({ code: "not-staged" });
		expect(readProviderStore(home)[0]?.digest).toBe(v1.digest);
	});

	test("a tampered installed version is not returned for launch", async () => {
		const v1 = await stageProvider(makeProvider(), {
			home,
			trustLocal: true,
		});
		await manageProvider(
			{ id: v1.manifest.id, action: "install", digest: v1.digest },
			home,
		);
		fs.writeFileSync(path.join(v1.directory, "worker.mjs"), "tampered\n");
		expect(readProviderStore(home)).toEqual([]);
	});

	test("two active providers cannot claim one harness", async () => {
		const first = await stageProvider(makeProvider(), {
			home,
			trustLocal: true,
		});
		await manageProvider(
			{ id: first.manifest.id, action: "install", digest: first.digest },
			home,
		);
		const second = await stageProvider(
			makeProvider({ id: "other.studio", publisher: "other" }),
			{ home, trustLocal: true },
		);
		await expect(
			manageProvider(
				{ id: second.manifest.id, action: "install", digest: second.digest },
				home,
			),
		).rejects.toMatchObject({ code: "harness-conflict" });
	});

	test("remove keeps a leased version until the lease ends", async () => {
		const v1 = await stageProvider(makeProvider(), {
			home,
			trustLocal: true,
		});
		await manageProvider(
			{ id: v1.manifest.id, action: "install", digest: v1.digest },
			home,
		);
		const lease = acquireProviderLease(v1.manifest.id, v1.digest, home);
		await manageProvider(
			{ id: v1.manifest.id, action: "remove", digest: v1.digest },
			home,
		);
		expect(readProviderStore(home)).toEqual([]);
		expect(fs.existsSync(v1.directory)).toBe(true);

		releaseProviderLease(lease.leaseId, home);
		await collectProviderGarbage(home);
		expect(fs.existsSync(v1.directory)).toBe(false);
	});

	test("remove with a staged digest drops only that version", async () => {
		const v1 = await stageProvider(makeProvider(), {
			home,
			trustLocal: true,
		});
		await manageProvider(
			{ id: v1.manifest.id, action: "install", digest: v1.digest },
			home,
		);
		const v2 = await stageProvider(
			makeProvider({ version: "1.1.0" }, "export const v = 2;\n"),
			{ home, trustLocal: true },
		);
		await manageProvider(
			{ id: v1.manifest.id, action: "remove", digest: v2.digest },
			home,
		);
		expect(readProviderStore(home)[0]?.digest).toBe(v1.digest);
		expect(fs.existsSync(v2.directory)).toBe(false);
		expect(listProviderCatalog(home)).toEqual([]);
	});

	test("removing an already-removed or unknown provider is a clean no-op", async () => {
		const v1 = await stageProvider(makeProvider(), { home, trustLocal: true });
		await manageProvider(
			{ id: v1.manifest.id, action: "install", digest: v1.digest },
			home,
		);
		await manageProvider(
			{ id: v1.manifest.id, action: "remove", digest: v1.digest },
			home,
		);
		await manageProvider(
			{ id: v1.manifest.id, action: "remove", digest: v1.digest },
			home,
		);
		await manageProvider(
			{ id: "never.staged", action: "remove", digest: "" },
			home,
		);
		expect(readProviderStore(home)).toEqual([]);
		await expect(
			manageProvider(
				{ id: v1.manifest.id, action: "disable", digest: v1.digest },
				home,
			),
		).rejects.toMatchObject({ code: "not-found" });
	});

	test("concurrent staging keeps both versions", async () => {
		const [a, b] = await Promise.all([
			stageProvider(makeProvider(), { home, trustLocal: true }),
			stageProvider(makeProvider({ version: "1.1.0" }, "export {};\n"), {
				home,
				trustLocal: true,
			}),
		]);
		expect(new Set([a.digest, b.digest]).size).toBe(2);
		expect(listProviderCatalog(home)).toHaveLength(2);
	});
});

describe("parsePack", () => {
	test("a pack entry cannot escape the package", () => {
		const data = Buffer.from("evil");
		const pack = {
			format: 1,
			digest: `sha256:${"0".repeat(64)}`,
			files: [
				{
					path: "../evil.mjs",
					size: data.length,
					sha256: sha256Hex(data),
					data: data.toString("base64"),
				},
			],
		};
		expect(() => parsePack(Buffer.from(JSON.stringify(pack)))).toThrow(
			"stay inside the package",
		);
	});
});
