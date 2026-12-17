import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { stageProvider } from "../../../packages/agent-setup/src/provider-store";
import { createChatRuntime } from "../../../packages/chat-runtime/src";
import { createBunChatDb } from "../../../packages/chat-runtime/src/testing/testRuntime/testRuntime";
import { launchRegistry } from "../../../packages/host-service/src/chat-v3/providers";
import type { HostDb } from "../../../packages/host-service/src/db";
import * as schema from "../../../packages/host-service/src/db/schema";
import { initTerminalBaseEnv } from "../../../packages/host-service/src/terminal/env";
import { TerminalAgentStore } from "../../../packages/host-service/src/terminal-agents";
import { resolveHostAgentConfig } from "../../../packages/host-service/src/terminal-agents/agent-config";
import { appRouter } from "../../../packages/host-service/src/trpc/router/router";
import type { HostServiceContext } from "../../../packages/host-service/src/types";

const fromHost = createRequire(
	join(import.meta.dir, "../../../packages/host-service/package.json"),
);
const { drizzle } = fromHost("drizzle-orm/bun-sqlite");
const { migrate } = fromHost("drizzle-orm/bun-sqlite/migrator");

export function openHost(home: string) {
	const sqlite = new Database(":memory:");
	const db: HostDb = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder: process.env.HOST_MIGRATIONS_FOLDER });
	const workspaceId = crypto.randomUUID();
	const projectId = crypto.randomUUID();
	const worktreePath = join(home, "workspace");
	mkdirSync(worktreePath);
	db.insert(schema.projects)
		.values({ id: projectId, repoPath: worktreePath })
		.run();
	db.insert(schema.workspaces)
		.values({
			id: workspaceId,
			projectId,
			worktreePath,
			name: "fixture",
			branch: "main",
		})
		.run();
	initTerminalBaseEnv();
	const changes = new EventEmitter();
	const chat = createChatRuntime({
		dataDir: join(home, "chat"),
		openDatabase: createBunChatDb,
		harnesses: launchRegistry(db, async () => null, undefined, new Map()),
		observer: {
			started() {},
			published() {
				changes.emit("change");
			},
			stopped() {
				changes.emit("change");
			},
		},
	});
	const caller = appRouter.createCaller({
		db,
		runtime: { chat: () => chat },
		terminalAgentStore: new TerminalAgentStore(),
		isAuthenticated: true,
		isLocalCaller: true,
	} as unknown as HostServiceContext);

	async function activate(dir: string, entry: string) {
		const build = await Bun.build({ entrypoints: [entry], target: "node" });
		assert.ok(build.success, build.logs.join("\n"));
		writeFileSync(
			join(dir, "worker.mjs"),
			new Uint8Array(await build.outputs[0].arrayBuffer()),
		);
		const {
			digest,
			manifest: { id, harness },
		} = await stageProvider(dir, { home, trustLocal: true });
		assert.equal(chat.live.supports(harness), false);
		await caller.providers.manage({ action: "install", id, digest });
		const { providers } = await caller.providers.list();
		const descriptor = providers.find((p) => p.id === id);
		assert.equal(descriptor?.state, "ready");
		assert.equal(descriptor?.digest, digest);
		assert.equal(chat.live.supports(harness), true);
	}

	async function installExample() {
		const dir = join(home, "example");
		mkdirSync(dir);
		const example = join(import.meta.dir, "../../example");
		for (const file of ["provider.json", "icon.png"])
			copyFileSync(join(example, file), join(dir, file));
		await activate(dir, join(example, "worker.ts"));
	}

	async function install(role: "parent" | "child") {
		const id = `fixture.${role}`;
		const harness = `fixture-${role}`;
		const parent = role === "parent";
		const dir = join(home, role);
		mkdirSync(dir);
		writeFileSync(
			join(dir, "provider.json"),
			JSON.stringify({
				format: 1,
				api: 1,
				id,
				harness,
				version: "1.0.0",
				publisher: "fixture",
				label: role,
				description: "Offline delegation fixture",
				binary: harness,
				engine: { kind: "worker", entry: "worker.mjs" },
				capabilities: ["chat", "delegate"],
				access: parent ? ["process", "delegation"] : ["process"],
				startModes: {
					modes: ["plan", "ask", "full-access"].map((id) => ({
						id,
						label: id,
					})),
					defaultModeId: "full-access",
				},
			}),
		);
		await activate(dir, join(import.meta.dir, "worker.ts"));
		const config = resolveHostAgentConfig(db, id);
		assert.ok(config);
		const selected = crypto.randomUUID();
		db.insert(schema.hostAgentConfigs)
			.values({
				id: selected,
				presetId: id,
				label: `${role} secondary`,
				command: config.command,
				promptTransport: config.promptTransport,
				displayOrder: db.select().from(schema.hostAgentConfigs).all().length,
				envJson: JSON.stringify({ FIXTURE_PROFILE: role }),
			})
			.run();
		assert.equal(resolveHostAgentConfig(db, id)?.id, config.id);
		return selected;
	}

	async function until(sessionId: string, ready: () => boolean) {
		while (!ready()) {
			const live = chat.live.require(sessionId);
			assert.notEqual(live.state.status, "dead", JSON.stringify(live.state));
			assert.notEqual(live.turn?.status, "failed", JSON.stringify(live.turn));
			await once(changes, "change");
		}
	}

	return {
		chat,
		caller,
		workspaceId,
		worktreePath,
		install,
		installExample,
		until,
		async close() {
			try {
				await chat.dispose();
			} finally {
				sqlite.close();
			}
		},
	};
}
