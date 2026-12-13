import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
	type ChatRuntime,
	FakeHarness,
	type HarnessFactoryOptions,
	type HarnessStartOptions,
} from "@superset/chat-runtime";
import { createTestRuntime, waitFor } from "@superset/chat-runtime/testing";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { HostDb } from "../../../db";
import * as schema from "../../../db/schema";
import { TerminalAgentStore } from "../../../terminal-agents";
import type { HostServiceContext } from "../../../types";
import { sessionsRouter } from "./sessions";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
let runtime: ChatRuntime;
let launches: HarnessFactoryOptions[];
let starts: HarnessStartOptions[];
let caller: ReturnType<typeof sessionsRouter.createCaller>;

beforeEach(() => {
	launches = [];
	starts = [];
	const sqlite = new Database(":memory:");
	const db = drizzle(sqlite, { schema }) as unknown as HostDb;
	migrate(db as never, {
		migrationsFolder: resolve(import.meta.dir, "../../../../drizzle"),
	});
	db.insert(schema.projects).values({ id: "project", repoPath: "/repo" }).run();
	db.insert(schema.workspaces)
		.values({
			id: WORKSPACE,
			projectId: "project",
			worktreePath: "/repo",
			branch: "main",
			name: "fixture",
		})
		.run();
	db.insert(schema.hostAgentConfigs)
		.values({
			id: "muse-config",
			presetId: "muse",
			command: "muse",
			promptTransport: "argv",
			label: "Muse Code",
			displayOrder: 1,
		})
		.run();
	const terminalAgentStore = new TerminalAgentStore();
	const fakeFactory = (options: HarnessFactoryOptions) => {
		launches.push(options);
		const harness = new FakeHarness({
			start: [
				{
					kind: "session",
					session: {
						status: "idle",
						harnessSessionId:
							options.resume?.harnessSessionId ?? `native-${options.sessionId}`,
					},
				},
			],
			turns: [[], []],
		});
		const start = harness.start.bind(harness);
		harness.start = (startOptions) => {
			starts.push(startOptions);
			return start(startOptions);
		};
		return harness;
	};
	runtime = createTestRuntime({
		observer: { started() {}, published() {}, stopped() {} },
		harnesses: new Map([["muse-msp", fakeFactory]]),
	});
	const ctx = {
		db,
		runtime: { chat: () => runtime },
		terminalAgentStore,
		isAuthenticated: true,
	} as unknown as HostServiceContext;
	caller = sessionsRouter.createCaller(ctx);
});
afterEach(async () => {
	await runtime.dispose();
});

describe("sessions router muse", () => {
	test("creates, lists, and reads a native Muse session in the mode asked for", async () => {
		expect(await caller.capabilities({ agent: "muse" })).toEqual({
			supported: true,
		});
		const created = await caller.create({
			workspaceId: WORKSPACE,
			agent: "muse",
			prompt: "Review this change",
			mode: "denyUnmatched",
		});
		expect(created.kind).toBe("chat");
		expect(launches).toHaveLength(1);
		expect(launches[0]?.harness).toBe("muse-msp");
		await waitFor(() => starts.length > 0);
		expect(starts[0]?.modeId).toBe("denyUnmatched");
		const listed = await caller.list({ workspaceId: WORKSPACE });
		expect(listed.map((session) => session.sessionId)).toContain(
			created.sessionId,
		);
		const got = await caller.get({
			workspaceId: WORKSPACE,
			sessionId: created.sessionId,
		});
		expect(got.session?.harness).toBe("muse-msp");
	});
});
