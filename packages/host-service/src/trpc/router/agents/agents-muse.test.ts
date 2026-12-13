import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { HostDb } from "../../../db";
import * as schema from "../../../db/schema";
import {
	chatLaunchTarget,
	validateAgentLaunchOptions,
	validateAgentModeSelection,
} from "./agents";

const workspaceId = "11111111-1111-1111-1111-111111111111";

function createTestDb(): HostDb {
	const sqlite = new Database(":memory:");
	const db = drizzle(sqlite, { schema });
	migrate(db, {
		migrationsFolder: resolve(import.meta.dir, "../../../../drizzle"),
	});
	return db as unknown as HostDb;
}

describe("muse chat launch target", () => {
	it("chats as Muse over the native MSP harness, by preset and by saved config", () => {
		const db = createTestDb();
		db.insert(schema.hostAgentConfigs)
			.values({
				id: "00000000-0000-0000-0000-0000000000m1",
				presetId: "muse",
				label: "Muse Code",
				command: "muse",
				argsJson: "[]",
				promptTransport: "argv",
				promptArgsJson: "[]",
				envJson: "{}",
				displayOrder: 0,
			})
			.run();
		db.insert(schema.hostAgentConfigs)
			.values({
				id: "00000000-0000-0000-0000-0000000000m2",
				presetId: "custom",
				label: "Work Muse",
				command: "/opt/bin/muse",
				argsJson: "[]",
				promptTransport: "argv",
				promptArgsJson: "[]",
				envJson: "{}",
				displayOrder: 1,
			})
			.run();
		expect(() =>
			validateAgentLaunchOptions(db, {
				agent: "00000000-0000-0000-0000-0000000000m2",
				surface: "chat",
				mode: "denyUnmatched",
			}),
		).not.toThrow();
		const museChat = {
			harness: "muse-msp",
			label: "Muse Code",
			agentConfigId: "00000000-0000-0000-0000-0000000000m1",
			attachments: [],
		};

		expect(
			chatLaunchTarget(db, {
				workspaceId,
				agent: "muse",
				prompt: "go",
				surface: "chat",
			}),
		).toEqual(museChat);
		for (const mode of [
			"onRequest",
			"promptUnmatched",
			"denyUnmatched",
			"allowAll",
		]) {
			expect(
				chatLaunchTarget(db, {
					workspaceId,
					agent: "muse",
					prompt: "go",
					surface: "chat",
					mode,
				}),
			).toEqual(museChat);
		}
		expect(() =>
			chatLaunchTarget(db, {
				workspaceId,
				agent: "muse",
				prompt: "go",
				surface: "chat",
				mode: "bypassPermissions",
			}),
		).toThrow('Unsupported launch mode "bypassPermissions" for Muse Code');
		expect(
			chatLaunchTarget(db, {
				workspaceId,
				agent: "00000000-0000-0000-0000-0000000000m2",
				prompt: "",
				surface: "chat",
			}),
		).toEqual({
			harness: "muse-msp",
			label: "Work Muse",
			agentConfigId: "00000000-0000-0000-0000-0000000000m2",
			attachments: [],
		});
		expect(
			validateAgentModeSelection("muse", "Muse Code", "allowAll", "chat"),
		).toBeUndefined();
		expect(() =>
			validateAgentModeSelection("muse", "Muse Code", "allowAll"),
		).toThrow("Muse Code does not support a launch mode override");
	});
});
