import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manageProvider, stageProvider } from "@superset/agent-setup";
import { FakeHarness } from "@superset/chat-runtime";
import { createTestRuntime } from "@superset/chat-runtime/testing";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { HostDb } from "../db";
import * as schema from "../db/schema";
import { resolveHostAgentConfig } from "../terminal-agents/agent-config";
import {
	canRecoverAccount,
	currentIdentityRevision,
	identityRevisionOf,
} from "./agentIdentity";
import { refreshProviders } from "./providers";

describe("agent identity revision", () => {
	test("registered harnesses bind to the selected UUID and detect edits to that profile", async () => {
		const home = mkdtempSync(join(tmpdir(), "identity-"));
		const previous = process.env.SUPERSET_HOME_DIR;
		const runMode = process.env.SUPERSET_HOST_RUN_MODE;
		process.env.SUPERSET_HOME_DIR = home;
		process.env.SUPERSET_HOST_RUN_MODE = "local";
		const sqlite = new Database(":memory:");
		const db = drizzle(sqlite, { schema });
		const host = db as unknown as HostDb;
		const identityRevision = (harness: string, id: string | null) =>
			currentIdentityRevision(host, harness, id);
		const harnesses = new Map<string, () => FakeHarness>();
		const runtime = createTestRuntime({ harnesses, identityRevision });
		try {
			migrate(db, { migrationsFolder: join(import.meta.dir, "../../drizzle") });
			for (const [id, harness] of [
				["example.studio", "example-studio"],
				["devin", "devin-acp"],
				["muse", "muse-msp"],
			] as const) {
				const dir = join(home, id);
				mkdirSync(dir);
				writeFileSync(
					join(dir, "provider.json"),
					JSON.stringify({
						format: 1,
						api: 1,
						id,
						harness,
						binary: "fixture",
						publisher: "paradev",
						label: id,
						version: "1.0.0",
						description: "",
						access: ["process"],
						capabilities: ["chat"],
						engine: { kind: "worker", entry: "worker.mjs" },
					}),
				);
				writeFileSync(join(dir, "worker.mjs"), "export {};");
				const { digest } = await stageProvider(dir, { trustLocal: true });
				await manageProvider({ id, digest, action: "install" });
				refreshProviders(host);
				const profile = resolveHostAgentConfig(host, id);
				if (!profile) throw new Error("Missing fixture profile");
				harnesses.set(
					harness,
					() =>
						new FakeHarness({
							start: [
								{
									kind: "session",
									session: { status: "idle", harnessSessionId: "native" },
								},
							],
							turns: [],
						}),
				);
				const { sessionId, epoch } = runtime.commands.createSession({
					commandId: randomUUID(),
					scopeId: "workspace",
					cwd: home,
					harness,
					agentConfigId: profile.id,
				});
				expect(await runtime.live.require(sessionId).whenStarted()).toBe(true);
				const bound = runtime.operations.identityRevision(sessionId, epoch);
				expect(bound).toBeString();
				expect(identityRevision(harness, id)).toBeNull();
				await runtime.live.dispose(sessionId);
				db.update(schema.hostAgentConfigs)
					.set({ envJson: JSON.stringify({ PROFILE: "different" }) })
					.where(eq(schema.hostAgentConfigs.id, profile.id))
					.run();
				expect(identityRevision(harness, profile.id)).not.toBe(bound);
				expect(() =>
					runtime.commands.continueSession({
						sessionId,
						cwd: home,
						harnessSessionId: "native",
					}),
				).toThrow(/different agent config/);
			}
		} finally {
			await runtime.dispose();
			sqlite.close();
			if (previous === undefined) delete process.env.SUPERSET_HOME_DIR;
			else process.env.SUPERSET_HOME_DIR = previous;
			if (runMode === undefined) delete process.env.SUPERSET_HOST_RUN_MODE;
			else process.env.SUPERSET_HOST_RUN_MODE = runMode;
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("a provider package update does not switch identity", async () => {
		const home = mkdtempSync(join(tmpdir(), "identity-upgrade-"));
		const previous = process.env.SUPERSET_HOME_DIR;
		const runMode = process.env.SUPERSET_HOST_RUN_MODE;
		process.env.SUPERSET_HOME_DIR = home;
		process.env.SUPERSET_HOST_RUN_MODE = "local";
		const sqlite = new Database(":memory:");
		const db = drizzle(sqlite, { schema });
		const host = db as unknown as HostDb;
		const id = "muse";
		const harness = "muse-msp";
		const writePackage = (dir: string, version: string, worker: string) => {
			mkdirSync(dir);
			writeFileSync(
				join(dir, "provider.json"),
				JSON.stringify({
					format: 1,
					api: 1,
					id,
					harness,
					binary: "fixture",
					publisher: "paradev",
					label: id,
					version,
					description: "",
					access: ["process"],
					capabilities: ["chat"],
					engine: { kind: "worker", entry: "worker.mjs" },
				}),
			);
			writeFileSync(join(dir, "worker.mjs"), worker);
		};
		try {
			migrate(db, { migrationsFolder: join(import.meta.dir, "../../drizzle") });
			writePackage(join(home, "v1"), "1.0.0", "export {};");
			const first = await stageProvider(join(home, "v1"), {
				trustLocal: true,
			});
			await manageProvider({ id, digest: first.digest, action: "install" });
			refreshProviders(host);
			const profile = resolveHostAgentConfig(host, id);
			if (!profile) throw new Error("Missing fixture profile");
			const stable = currentIdentityRevision(host, harness, profile.id);
			expect(stable).toBeString();
			writePackage(join(home, "v2"), "1.0.1", "export const v = 2;");
			const second = await stageProvider(join(home, "v2"), {
				trustLocal: true,
			});
			expect(second.digest).not.toBe(first.digest);
			await manageProvider({ id, digest: second.digest, action: "install" });
			refreshProviders(host);
			expect(currentIdentityRevision(host, harness, profile.id)).toBe(stable);
			db.update(schema.hostAgentConfigs)
				.set({ envJson: JSON.stringify({ PROFILE: "different" }) })
				.where(eq(schema.hostAgentConfigs.id, profile.id))
				.run();
			expect(currentIdentityRevision(host, harness, profile.id)).not.toBe(
				stable,
			);
		} finally {
			sqlite.close();
			if (previous === undefined) delete process.env.SUPERSET_HOME_DIR;
			else process.env.SUPERSET_HOME_DIR = previous;
			if (runMode === undefined) delete process.env.SUPERSET_HOST_RUN_MODE;
			else process.env.SUPERSET_HOST_RUN_MODE = runMode;
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("the same account env in any key order gives one revision", () => {
		const first = identityRevisionOf({
			presetId: "claude",
			command: "claude",
			env: { CLAUDE_CONFIG_DIR: "/work", OTHER: "x" },
		});
		const reordered = identityRevisionOf({
			presetId: "claude",
			command: "claude",
			env: { OTHER: "x", CLAUDE_CONFIG_DIR: "/work" },
		});
		expect(reordered).toBe(first);
	});

	test("an env edit under the same config id changes the revision", () => {
		const before = identityRevisionOf({
			presetId: "claude",
			command: "claude",
			env: { CLAUDE_CONFIG_DIR: "/personal" },
		});
		const after = identityRevisionOf({
			presetId: "claude",
			command: "claude",
			env: { CLAUDE_CONFIG_DIR: "/work" },
		});
		expect(after).not.toBe(before);
		expect(before).not.toContain("/personal");
	});

	test("unchanged settings never prove the active login", () => {
		expect(canRecoverAccount({ current: null, confirmedByUser: true })).toBe(
			false,
		);
		expect(canRecoverAccount({ current: "rev-1" })).toBe(false);
		expect(
			canRecoverAccount({
				confirmedByUser: true,
				recorded: "rev-1",
				current: "rev-2",
			}),
		).toBe(false);
		expect(
			canRecoverAccount({
				recorded: "rev-1",
				current: "rev-1",
			}),
		).toBe(false);
		expect(
			canRecoverAccount({
				current: "rev-1",
				recorded: "rev-1",
				confirmedByUser: true,
			}),
		).toBe(true);
	});
});
