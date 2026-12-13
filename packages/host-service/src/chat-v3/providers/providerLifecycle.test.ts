import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
	listProviderLeases,
	manageProvider,
	stageProvider,
} from "@superset/agent-setup";
import {
	createTestRuntime,
	journalEnvelopes,
	waitFor,
} from "@superset/chat-runtime/testing";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { HostDb } from "../../db";
import * as schema from "../../db/schema";
import {
	initTerminalBaseEnv,
	resetTerminalBaseEnvForTests,
} from "../../terminal/env";
import { resolveHostAgentConfig } from "../../terminal-agents/agent-config";
import { currentIdentityRevision } from "../agentIdentity";
import { providerEnvironment } from "./adapter";
import {
	launchRegistry,
	providerForHarness,
	providerModels,
	providerQuota,
	providerSnapshot,
	refreshProviders,
} from "./index";

test("worker environment includes only the intended profile and excludes unrelated providers", () => {
	expect(
		providerEnvironment(
			{
				PATH: "path",
				OTHER_PRIVATE: "not shared",
				DEVEX_MODE: "user",
				PROFILE: "demo",
				ELECTRON_RUN_AS_NODE: "1",
				NODE_OPTIONS: "--trace-warnings",
			},
			["PROFILE"],
			"devex",
		),
	).toEqual({ PATH: "path", DEVEX_MODE: "user", PROFILE: "demo" });
});

test("install an unfamiliar ACP provider after mount, preserve an active conversation through disable and release its lease", async () => {
	const home = mkdtempSync(join(tmpdir(), "provider registry "));
	const prev = process.env.SUPERSET_HOME_DIR;
	const runMode = process.env.SUPERSET_HOST_RUN_MODE;
	process.env.SUPERSET_HOME_DIR = home;
	process.env.SUPERSET_HOST_RUN_MODE = "local";
	const sqlite = new Database(":memory:");
	const db = drizzle(sqlite, { schema });
	const host = db as unknown as HostDb;
	const pkg = join(home, "fixture");
	const script = join(home, "example.mjs");
	const id = "example.agent";
	const harness = "example-stdio";
	const scopeId = randomUUID();
	let runtime: ReturnType<typeof createTestRuntime> | undefined;
	try {
		initTerminalBaseEnv({ PATH: dirname(process.execPath) });
		migrate(db, {
			migrationsFolder: resolve(import.meta.dir, "../../../drizzle"),
		});
		const harnesses = launchRegistry(
			host,
			async () => null,
			undefined,
			new Map(),
		);
		const chat = createTestRuntime({
			harnesses,
			identityRevision: (key, profile) =>
				currentIdentityRevision(host, key, profile),
		});
		runtime = chat;
		expect(chat.live.supports(harness)).toBe(false);
		mkdirSync(pkg);
		writeFileSync(
			script,
			`import {createInterface} from 'node:readline'
for await(const line of createInterface({input:process.stdin})){
const {method,id}=JSON.parse(line)
if(id==null)continue
const send=v=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...v})+"\\n")
if(method==="session/prompt")send({method:"session/update",params:{sessionId:"native",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"fixture replied"}}}})
send({id,result:method==="initialize"?{protocolVersion:1,agentCapabilities:{}}:method==="session/new"?{sessionId:"native"}:{stopReason:"end_turn"}})
}`,
		);
		writeFileSync(
			join(pkg, "provider.json"),
			JSON.stringify({
				format: 1,
				api: 1,
				id,
				harness,
				binary: "bun",
				engine: { kind: "acp", args: [script], protocolVersion: 1 },
				label: "Test",
				description: "Local",
				version: "1.0.0",
				publisher: "example",
				access: ["process"],
				capabilities: ["chat"],
			}),
		);
		const { digest } = await stageProvider(pkg, { trustLocal: true });
		await manageProvider({ id, digest, action: "install" });
		refreshProviders(host);
		expect(
			providerSnapshot(host).providers.find((p) => p.id === id)?.state,
		).toBe("ready");
		const config = resolveHostAgentConfig(host, id);
		expect(config?.presetId).toBe(id);
		const { sessionId } = chat.commands.createSession({
			commandId: randomUUID(),
			scopeId,
			harness,
			cwd: home,
			agentConfigId: config?.id,
		});
		await waitFor(() => chat.live.get(sessionId)?.state.status === "idle");
		expect(listProviderLeases().some((p) => p.digest === digest)).toBe(true);
		await manageProvider({ id, digest, action: "disable" });
		refreshProviders(host);
		expect(chat.live.supports(harness)).toBe(false);
		chat.live
			.require(sessionId)
			.prompt([{ type: "text", text: "ping" }], randomUUID());
		await waitFor(() =>
			journalEnvelopes(chat, sessionId).some(
				({ event }) =>
					event.type === "item" &&
					event.item.kind === "agent_message" &&
					event.item.text === "fixture replied",
			),
		);
		await chat.live.dispose(sessionId);
		expect(listProviderLeases().some((p) => p.digest === digest)).toBe(false);
	} finally {
		await runtime?.dispose();
		sqlite.close();
		resetTerminalBaseEnvForTests();
		if (prev === undefined) delete process.env.SUPERSET_HOME_DIR;
		else process.env.SUPERSET_HOME_DIR = prev;
		if (runMode === undefined) delete process.env.SUPERSET_HOST_RUN_MODE;
		else process.env.SUPERSET_HOST_RUN_MODE = runMode;
		rmSync(home, { recursive: true, force: true });
	}
});

const compiledExample = resolve(
	import.meta.dir,
	"../../../../../providers/dist/example.studio",
);
test.skipIf(!existsSync(join(compiledExample, "worker.mjs")))(
	"compiled example.studio installs, chats, reports models and quota once, and stays readable after removal and restart",
	async () => {
		const dist = compiledExample;
		const home = mkdtempSync(join(tmpdir(), "provider example "));
		const prev = process.env.SUPERSET_HOME_DIR;
		const runMode = process.env.SUPERSET_HOST_RUN_MODE;
		process.env.SUPERSET_HOME_DIR = home;
		process.env.SUPERSET_HOST_RUN_MODE = "local";
		const sqlite = new Database(":memory:");
		const db = drizzle(sqlite, { schema });
		const host = db as unknown as HostDb;
		const id = "example.studio";
		const harness = "example-studio";
		const scopeId = randomUUID();
		let runtime: ReturnType<typeof createTestRuntime> | undefined;
		let sqlite2: Database | undefined;
		try {
			initTerminalBaseEnv({ PATH: dirname(process.execPath) });
			migrate(db, {
				migrationsFolder: resolve(import.meta.dir, "../../../drizzle"),
			});
			const harnesses = launchRegistry(
				host,
				async () => null,
				undefined,
				new Map(),
			);
			const chat = createTestRuntime({ harnesses });
			runtime = chat;
			expect(chat.live.supports(harness)).toBe(false);
			const { digest } = await stageProvider(dist, { trustLocal: true });
			await manageProvider({ id, digest, action: "install" });
			refreshProviders(host);
			const descriptor = providerSnapshot(host).providers.find(
				(p) => p.id === id,
			);
			expect(descriptor?.state).toBe("ready");
			expect(descriptor).not.toHaveProperty("directory");
			expect(descriptor).not.toHaveProperty("engine");
			const config = resolveHostAgentConfig(host, id);
			expect(config?.presetId).toBe(id);
			const other = resolveHostAgentConfig(host, "codex");
			const wrongProfile = harnesses.get(harness)?.({
				scopeId,
				sessionId: "wrong-profile",
				cwd: home,
				harness,
				agentConfigId: other?.id,
			});
			await expect(
				wrongProfile?.start({ cwd: home })[Symbol.asyncIterator]().next(),
			).rejects.toThrow("different provider");
			await wrongProfile?.dispose();
			const models = await providerModels(host, {
				sessionId: "model-discovery-test",
				scopeId,
				harness,
				cwd: home,
				agentConfigId: config?.id,
			});
			expect(models?.availability).toBe("reported");
			expect(models?.models.map((m) => m.id)).toEqual([
				"example-1",
				"example-2",
			]);
			const [quotaA, quotaB] = await Promise.all([
				providerQuota(host),
				providerQuota(host),
			]);
			expect(quotaA).toHaveLength(1);
			expect(quotaA[0]?.agent as string).toBe(id);
			expect(quotaB).toBe(quotaA);
			const quotaC = await providerQuota(host);
			expect(quotaC[0]?.fetchedAt).toEqual(quotaA[0]?.fetchedAt);
			db.insert(schema.hostAgentConfigs)
				.values({
					id: randomUUID(),
					presetId: id,
					iconId: null,
					label: "Example Second",
					command: "example-agent",
					argsJson: "[]",
					promptTransport: "argv",
					promptArgsJson: "[]",
					resumeArgsJson: "[]",
					forkArgsJson: "[]",
					envJson: JSON.stringify({ EXAMPLE_AGENT_PROFILE: "second" }),
					displayOrder: 99,
				})
				.run();
			const quotaTwoProfiles = await providerQuota(host, undefined, {
				forceRefresh: true,
			});
			expect(quotaTwoProfiles).toHaveLength(1);
			expect(quotaTwoProfiles[0]?.accountKey).toBe("example-demo-account");
			const { sessionId } = chat.commands.createSession({
				commandId: randomUUID(),
				scopeId,
				harness,
				cwd: home,
				agentConfigId: config?.id,
			});
			await waitFor(() => chat.live.get(sessionId)?.state.status === "idle");
			chat.live
				.require(sessionId)
				.prompt([{ type: "text", text: "ping" }], randomUUID());
			await waitFor(() =>
				journalEnvelopes(chat, sessionId).some(
					({ event }) =>
						event.type === "item" &&
						event.item.kind === "agent_message" &&
						String(event.item.text).includes("ping"),
				),
			);
			await chat.live.dispose(sessionId);
			await manageProvider({ id, digest, action: "remove" });
			refreshProviders(host);
			expect(chat.live.supports(harness)).toBe(false);
			expect(providerForHarness(host, harness)?.state).toBe("unavailable");
			sqlite2 = new Database(":memory:");
			const db2 = drizzle(sqlite2, { schema });
			migrate(db2, {
				migrationsFolder: resolve(import.meta.dir, "../../../drizzle"),
			});
			const host2 = db2 as unknown as HostDb;
			refreshProviders(host2);
			const historical = providerForHarness(host2, harness);
			expect(historical?.label).toBe("Example Studio");
			expect(historical?.state).toBe("unavailable");
			expect(historical).not.toHaveProperty("directory");
		} finally {
			await runtime?.dispose();
			sqlite.close();
			sqlite2?.close();
			resetTerminalBaseEnvForTests();
			if (prev === undefined) delete process.env.SUPERSET_HOME_DIR;
			else process.env.SUPERSET_HOME_DIR = prev;
			if (runMode === undefined) delete process.env.SUPERSET_HOST_RUN_MODE;
			else process.env.SUPERSET_HOST_RUN_MODE = runMode;
			rmSync(home, { recursive: true, force: true });
		}
	},
);
