import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { HostDb } from "../../../db";
import * as schema from "../../../db/schema";
import {
	buildAgentCommandString,
	chatLaunchTarget,
	validateAgentLaunchOptions,
} from "./agents";

const argvConfig = {
	id: "00000000-0000-0000-0000-000000000001",
	presetId: "claude",
	label: "Claude",
	command: "claude",
	args: ["--dangerously-skip-permissions"],
	promptTransport: "argv" as const,
	promptArgs: [],
	resumeArgs: ["--resume"],
	forkArgs: ["--resume", "{sessionId}", "--fork-session"],
	env: {},
};

const MIGRATIONS_FOLDER = resolve(import.meta.dir, "../../../../drizzle");

function createTestDb(): HostDb {
	const sqlite = new Database(":memory:");
	const db = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
	return db as unknown as HostDb;
}

describe("buildAgentCommandString for Devin", () => {
	it.each([
		{ args: ["--permission-mode", "dangerous"] },
		{ args: ["--permission-mode=dangerous"] },
	])("overrides the Devin terminal mode $args without changing saved arguments", ({
		args,
	}) => {
		const devin = {
			...argvConfig,
			presetId: "devin",
			command: "devin",
			args: [...args, "--sandbox"],
			promptArgs: ["--"],
		};
		expect(
			buildAgentCommandString(devin, "hello", ["--permission-mode", "auto"]),
		).toBe("devin --sandbox --permission-mode auto -- hello");
		expect(devin.args).toEqual([...args, "--sandbox"]);
	});

	it("replaces a saved Devin model when launching a Fusion pair", () => {
		const devin = {
			...argvConfig,
			presetId: "devin",
			command: "devin",
			args: ["--model=swe-2-1-medium", "--permission-mode", "auto"],
		};
		const pair = "fusion-claude-opus-5-5-high-sidekick-swe-2-1-medium";
		expect(buildAgentCommandString(devin, "", ["--model", pair])).toBe(
			`devin --permission-mode auto --model ${pair}`,
		);
	});
});

describe("Devin chat launch", () => {
	it("uses the Devin chat modes for saved custom configurations", () => {
		const db = createTestDb();
		const agent = "00000000-0000-0000-0000-0000000000d9";
		const workspaceId = "11111111-1111-1111-1111-111111111111";
		db.insert(schema.hostAgentConfigs)
			.values({
				id: agent,
				presetId: "custom",
				label: "Work Devin",
				command: "C:\\bin\\devin.exe",
				promptTransport: "argv",
				displayOrder: 1,
			})
			.run();
		const selection = { agent, surface: "chat" as const, mode: "plan" };
		expect(() => validateAgentLaunchOptions(db, selection)).not.toThrow();
		expect(
			chatLaunchTarget(db, { ...selection, workspaceId, prompt: "go" }),
		).toMatchObject({ harness: "devin-acp", agentConfigId: agent });
		expect(() =>
			validateAgentLaunchOptions(db, { ...selection, mode: "dangerous" }),
		).toThrow("Unsupported launch mode");
	});
});
