import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	listProviderLeases,
	manageProvider,
	stageProvider,
	stageProviderPack,
} from "../../../packages/agent-setup/src/provider-store";
import { createChatRuntime } from "../../../packages/chat-runtime/src/index";
import { createBunChatDb } from "../../../packages/chat-runtime/src/testing/testRuntime/testRuntime";
import { journalEnvelopes } from "../../../packages/chat-runtime/src/testing/testUtils/testUtils";
import {
	launchRegistry,
	providerForHarness,
	providerForPreset,
	providerModels,
	providerQuota,
	providerSnapshot,
	refreshProviders,
} from "../../../packages/host-service/src/chat-v3/providers/index";
import type { HostDb } from "../../../packages/host-service/src/db";
import * as schema from "../../../packages/host-service/src/db/schema";
import {
	initTerminalBaseEnv,
	resetTerminalBaseEnvForTests,
} from "../../../packages/host-service/src/terminal/env";
import { resolveHostAgentConfig } from "../../../packages/host-service/src/terminal-agents/agent-config";
import {
	HARNESS,
	NATIVE_SESSION_PREFIX,
	PROVIDER_ID,
	repoRoot,
	type VerificationContext,
} from "./context";
import { assert, Checker, waitUntil } from "./evidence";
import { buildAndStageUpdate } from "./storePhase";

const requireFromHost = createRequire(
	join(repoRoot, "packages/host-service/package.json"),
);
const { drizzle } = (await import(
	pathToFileURL(requireFromHost.resolve("drizzle-orm/bun-sqlite")).href
)) as {
	drizzle: (client: unknown, config: { schema: unknown }) => unknown;
};
const { migrate } = (await import(
	pathToFileURL(requireFromHost.resolve("drizzle-orm/bun-sqlite/migrator")).href
)) as {
	migrate: (db: unknown, config: { migrationsFolder: string }) => void;
};

type OpenHost = ReturnType<typeof openHost>;

function openHost(ctx: VerificationContext) {
	const sqlite = new Database(":memory:");
	const db = drizzle(sqlite, { schema });
	migrate(db, {
		migrationsFolder: resolve(repoRoot, "packages/host-service/drizzle"),
	});
	const host = db as unknown as HostDb;
	const harnesses = launchRegistry(
		host,
		async () => null,
		undefined,
		new Map(),
	);
	const chat = createChatRuntime({
		dataDir: ctx.chatDataDir,
		openDatabase: createBunChatDb,
		harnesses,
	});
	return { sqlite, host, chat, harnesses };
}

async function closeHost(open: OpenHost): Promise<void> {
	await open.chat.dispose();
	open.sqlite.close();
}

function agentTexts(open: OpenHost, sessionId: string): string[] {
	return journalEnvelopes(open.chat, sessionId).flatMap(
		({ event }): string[] =>
			event.type === "item" && event.item.kind === "agent_message"
				? [event.item.text as string]
				: [],
	);
}

async function promptAndWait(
	open: OpenHost,
	sessionId: string,
	text: string,
	expectReply: string,
): Promise<string> {
	const before = agentTexts(open, sessionId).length;
	open.chat.live
		.require(sessionId)
		.prompt([{ type: "text", text }], randomUUID());
	await waitUntil(`reply to "${text}"`, () =>
		agentTexts(open, sessionId).some((t) => t.includes(expectReply)),
	);
	const after = agentTexts(open, sessionId);
	assert.ok(after.length > before, "journal must grow after a prompt");
	return after[after.length - 1] ?? "";
}

export async function hostPhase(
	ctx: VerificationContext,
	check: Checker,
): Promise<void> {
	const prevHome = process.env.SUPERSET_HOME_DIR;
	const prevMode = process.env.SUPERSET_HOST_RUN_MODE;
	process.env.SUPERSET_HOME_DIR = ctx.home;
	process.env.SUPERSET_HOST_RUN_MODE = "local";
	initTerminalBaseEnv({ PATH: dirname(process.execPath) });
	const scopeId = randomUUID();
	let first: OpenHost | undefined;
	let second: OpenHost | undefined;
	let third: OpenHost | undefined;
	let sessionId = "";
	let nativeSessionId = "";
	let journalBeforeRestart: string[] = [];
	let activeDigest = ctx.digest;
	try {
		first = openHost(ctx);
		const host1 = first;
		let configId: string | undefined;

		await check.check(
			"unknown provider and harness are absent from the host",
			() => {
				assert.equal(
					providerForPreset(host1.host, "no.such.provider"),
					undefined,
				);
				assert.equal(
					providerForHarness(host1.host, "no-such-harness"),
					undefined,
				);
				assert.equal(host1.chat.live.supports("no-such-harness"), false);
				assert.equal(
					providerSnapshot(host1.host).providers.some(
						(p) => p.id === "no.such.provider",
					),
					false,
				);
				return "no descriptor, no preset, no live harness for the unknown ids";
			},
		);

		await check.check(
			"host registration publishes the installed provider as ready",
			() => {
				refreshProviders(host1.host);
				const descriptor = providerSnapshot(host1.host).providers.find(
					(p) => p.id === PROVIDER_ID,
				);
				assert.ok(descriptor, "descriptor present");
				assert.equal(descriptor.state, "ready");
				assert.equal(descriptor.harness, HARNESS);
				assert.equal(descriptor.digest, ctx.digest);
				assert.ok(
					!("directory" in descriptor),
					"descriptor hides the install dir",
				);
				assert.ok(!("engine" in descriptor), "descriptor hides the engine");
				assert.equal(host1.chat.live.supports(HARNESS), true);
				const config = resolveHostAgentConfig(host1.host, PROVIDER_ID);
				assert.equal(config?.presetId, PROVIDER_ID);
				configId = config?.id;
				assert.ok(configId, "managed agent config reconciled");
				return `state=ready config=${configId} revision=${providerSnapshot(host1.host).revision.slice(0, 12)}`;
			},
		);

		await check.expectFailure(
			"a profile from another provider cannot launch this harness",
			async () => {
				const other = resolveHostAgentConfig(host1.host, "codex");
				const wrong = host1.harnesses.get(HARNESS)?.({
					scopeId,
					sessionId: "wrong-profile",
					cwd: ctx.home,
					harness: HARNESS,
					agentConfigId: other?.id,
				});
				assert.ok(wrong, "factory exists");
				try {
					await wrong.start({ cwd: ctx.home })[Symbol.asyncIterator]().next();
				} finally {
					await wrong.dispose();
				}
			},
			"different provider",
		);

		await check.check(
			"model and usage queries run through short-lived workers",
			async () => {
				const models = await providerModels(host1.host, {
					sessionId: "model-discovery-verification",
					scopeId,
					harness: HARNESS,
					cwd: ctx.home,
					agentConfigId: configId,
				});
				assert.equal(models?.availability, "reported");
				assert.deepEqual(
					models?.models.map((m) => m.id),
					["example-1", "example-2"],
				);
				const quotaA = await providerQuota(host1.host);
				assert.equal(quotaA.length, 1);
				assert.equal(quotaA[0]?.agent, PROVIDER_ID);
				assert.deepEqual(
					quotaA[0]?.windows.map((w) => w.id),
					["daily", "weekly"],
				);
				const quotaB = await providerQuota(host1.host);
				assert.equal(
					quotaB[0]?.fetchedAt.getTime(),
					quotaA[0]?.fetchedAt.getTime(),
					"second quota call is served from the host cache",
				);
				return `models=${models?.models.length} quotaAgent=${quotaA[0]?.agent} cached=true`;
			},
		);

		await check.check(
			"session starts, answers, and takes dynamic controls live",
			async () => {
				const created = host1.chat.commands.createSession({
					commandId: randomUUID(),
					scopeId,
					harness: HARNESS,
					cwd: ctx.home,
					agentConfigId: configId,
				});
				sessionId = created.sessionId;
				await waitUntil(
					"session idle",
					() => host1.chat.live.get(sessionId)?.state.status === "idle",
				);
				const live = host1.chat.live.require(sessionId);
				nativeSessionId = live.state.harnessSessionId ?? "";
				assert.ok(
					nativeSessionId.startsWith(NATIVE_SESSION_PREFIX),
					"fresh session mints its own native session id",
				);
				assert.ok(
					listProviderLeases(ctx.home).some((l) => l.digest === ctx.digest),
					"live session leases its exact digest",
				);
				await promptAndWait(
					host1,
					sessionId,
					"host ping",
					"[balanced/standard] host ping",
				);
				assert.equal(await live.setConfigOption("tone", "verbose"), true);
				await waitUntil("tone control applied", () =>
					Boolean(
						live.state.configOptions?.some(
							(o) => o.id === "tone" && o.currentValue === "verbose",
						),
					),
				);
				assert.deepEqual(
					live.state.configOptions
						?.find((o) => o.id === "depth")
						?.options.map((o) => o.id),
					["standard", "deep"],
				);
				assert.equal(await live.setConfigOption("depth", "brief"), false);
				assert.equal(await live.setConfigOption("depth", "deep"), true);
				assert.equal(await live.setMode("review"), true);
				await waitUntil(
					"review mode confirmed",
					() => !live.state.modeUnconfirmed,
				);
				assert.equal(await live.setMode("bogus"), false);
				assert.equal(
					live.state.modeUnconfirmed,
					true,
					"a rejected mode change must leave the mode unconfirmed",
				);
				live.prompt(
					[{ type: "text", text: "/summarize host controls" }],
					randomUUID(),
				);
				await waitUntil(
					"prompt held by the mode gate",
					() => live.queueState.prompts.length === 1,
				);
				assert.ok(
					!agentTexts(host1, sessionId).some((t) =>
						t.includes("Summary of host controls"),
					),
					"no prompt may reach the agent while its mode is unconfirmed",
				);
				assert.equal(await live.setMode("review"), true);
				await waitUntil(
					"review mode reconfirmed",
					() => !live.state.modeUnconfirmed,
				);
				live.resumeQueue();
				await waitUntil("held prompt released after reconfirming review", () =>
					agentTexts(host1, sessionId).some((t) =>
						t.includes("[verbose/deep] Summary of host controls"),
					),
				);
				live.prompt(
					[{ type: "text", text: "research: host controls" }],
					randomUUID(),
				);
				await waitUntil(
					"background task visible",
					() => (live.state.backgroundTasks?.length ?? 0) > 0,
				);
				const taskId = live.state.backgroundTasks?.[0]?.id;
				assert.ok(taskId, "task id");
				assert.equal(await live.stopBackgroundTask(taskId), true);
				await waitUntil("background task stopped", () =>
					Boolean(
						live.state.backgroundTasks?.some(
							(t) => t.id === taskId && t.subagentStatus === "stopped",
						),
					),
				);
				return `native=${nativeSessionId} task=${taskId} replies=${agentTexts(host1, sessionId).length}`;
			},
		);

		await check.check(
			"disable blocks new starts but the live session keeps answering",
			async () => {
				const liveBefore = host1.chat.live.get(sessionId);
				if (liveBefore?.state.modeUnconfirmed && liveBefore.state.modeId)
					await liveBefore.setMode(liveBefore.state.modeId);
				await manageProvider(
					{ id: PROVIDER_ID, digest: activeDigest, action: "disable" },
					ctx.home,
				);
				refreshProviders(host1.host);
				assert.equal(
					providerSnapshot(host1.host).providers.find(
						(p) => p.id === PROVIDER_ID,
					)?.state,
					"disabled",
				);
				assert.equal(host1.chat.live.supports(HARNESS), false);
				try {
					await promptAndWait(host1, sessionId, "still here", "still here");
					await host1.chat.live.dispose(sessionId);
					assert.equal(
						listProviderLeases(ctx.home).some(
							(l) => l.digest === activeDigest,
						),
						false,
						"lease released on dispose",
					);
					assert.ok(agentTexts(host1, sessionId).length >= 3);
				} finally {
					journalBeforeRestart = agentTexts(host1, sessionId);
				}
				return `journal replies kept=${journalBeforeRestart.length}`;
			},
		);

		let sessionV1 = "";
		await check.check(
			"update swaps new starts to 1.0.1 while a live 1.0.0 session finishes",
			async () => {
				await manageProvider(
					{ id: PROVIDER_ID, digest: activeDigest, action: "enable" },
					ctx.home,
				);
				refreshProviders(host1.host);
				assert.equal(host1.chat.live.supports(HARNESS), true);
				const created = host1.chat.commands.createSession({
					commandId: randomUUID(),
					scopeId,
					harness: HARNESS,
					cwd: ctx.home,
					agentConfigId: configId,
				});
				sessionV1 = created.sessionId;
				await waitUntil(
					"v1 session idle",
					() => host1.chat.live.get(sessionV1)?.state.status === "idle",
				);
				await promptAndWait(host1, sessionV1, "on v1", "on v1");
				const sub = new Checker("update-build");
				const digestV2 = await buildAndStageUpdate(ctx, sub);
				check.results.push(...sub.results);
				assert.ok(digestV2, "update digest built");
				await manageProvider(
					{ id: PROVIDER_ID, digest: digestV2, action: "update" },
					ctx.home,
				);
				activeDigest = digestV2;
				refreshProviders(host1.host);
				const descriptor = providerSnapshot(host1.host).providers.find(
					(p) => p.id === PROVIDER_ID,
				);
				assert.equal(descriptor?.version, "1.0.1");
				assert.equal(descriptor?.digest, digestV2);
				await promptAndWait(
					host1,
					sessionV1,
					"v1 still answering",
					"v1 still answering",
				);
				assert.ok(
					listProviderLeases(ctx.home).some((l) => l.digest === ctx.digest),
					"live session still leases v1 after the update",
				);
				const createdV2 = host1.chat.commands.createSession({
					commandId: randomUUID(),
					scopeId,
					harness: HARNESS,
					cwd: ctx.home,
					agentConfigId: configId,
				});
				await waitUntil(
					"v2 session idle",
					() =>
						host1.chat.live.get(createdV2.sessionId)?.state.status === "idle",
				);
				assert.ok(
					listProviderLeases(ctx.home).some((l) => l.digest === digestV2),
					"new session leases v2",
				);
				await promptAndWait(host1, createdV2.sessionId, "on v2", "on v2");
				await host1.chat.live.dispose(sessionV1);
				await host1.chat.live.dispose(createdV2.sessionId);
				assert.equal(listProviderLeases(ctx.home).length, 0);
				return `active=1.0.1 digest=${digestV2.slice(0, 19)}...`;
			},
		);

		await check.check(
			"rollback returns new starts to the previous digest",
			async () => {
				await manageProvider(
					{
						id: PROVIDER_ID,
						digest: ctx.digest,
						action: "rollback",
						expectedActiveDigest: activeDigest,
					},
					ctx.home,
				);
				activeDigest = ctx.digest;
				refreshProviders(host1.host);
				const descriptor = providerSnapshot(host1.host).providers.find(
					(p) => p.id === PROVIDER_ID,
				);
				assert.equal(descriptor?.version, "1.0.0");
				assert.equal(descriptor?.digest, ctx.digest);
				return "active=1.0.0 after rollback";
			},
		);

		await closeHost(host1);
		first = undefined;
		second = openHost(ctx);
		const host2 = second;

		await check.check(
			"restart keeps the journal and quietly restores the native session",
			async () => {
				refreshProviders(host2.host);
				assert.equal(
					providerSnapshot(host2.host).providers.find(
						(p) => p.id === PROVIDER_ID,
					)?.state,
					"ready",
				);
				assert.deepEqual(agentTexts(host2, sessionId), journalBeforeRestart);
				const config2 = resolveHostAgentConfig(host2.host, PROVIDER_ID);
				const resumed = host2.chat.commands.createSession({
					commandId: randomUUID(),
					scopeId,
					harness: HARNESS,
					cwd: ctx.home,
					agentConfigId: config2?.id,
					resume: { harnessSessionId: nativeSessionId },
				});
				await waitUntil(
					"resumed session idle",
					() => host2.chat.live.get(resumed.sessionId)?.state.status === "idle",
				);
				assert.equal(
					host2.chat.live.require(resumed.sessionId).state.harnessSessionId,
					nativeSessionId,
				);
				assert.equal(
					agentTexts(host2, resumed.sessionId).length,
					0,
					"quiet restore must not replay old replies into the new journal",
				);
				await promptAndWait(
					host2,
					resumed.sessionId,
					"resumed after restart",
					"resumed after restart",
				);
				await host2.chat.live.dispose(resumed.sessionId);
				return `old replies=${journalBeforeRestart.length} replayed=0`;
			},
		);

		await check.check(
			"removal keeps history readable and the provider unavailable",
			async () => {
				await manageProvider(
					{ id: PROVIDER_ID, digest: activeDigest, action: "remove" },
					ctx.home,
				);
				refreshProviders(host2.host);
				assert.equal(host2.chat.live.supports(HARNESS), false);
				const gone = providerForHarness(host2.host, HARNESS);
				assert.equal(gone?.state, "unavailable");
				assert.equal(gone?.label, "Example Studio");
				assert.ok(gone && !("directory" in gone));
				assert.deepEqual(agentTexts(host2, sessionId), journalBeforeRestart);
				return "descriptor retained as unavailable, journal unchanged";
			},
		);

		await closeHost(host2);
		second = undefined;
		third = openHost(ctx);
		const host3 = third;

		await check.check(
			"unavailable identity and journal survive a second restart",
			() => {
				refreshProviders(host3.host);
				const gone = providerForHarness(host3.host, HARNESS);
				assert.equal(gone?.state, "unavailable");
				assert.equal(gone?.label, "Example Studio");
				assert.equal(
					providerForHarness(host3.host, "no-such-harness"),
					undefined,
				);
				assert.deepEqual(agentTexts(host3, sessionId), journalBeforeRestart);
				return "inactive descriptor reloaded from the temp home";
			},
		);

		await check.check(
			"reinstall restores chat on the retained native session",
			async () => {
				const staged = await stageProviderPack(ctx.packCopy, {
					home: ctx.home,
					trustLocal: true,
				});
				await manageProvider(
					{ id: PROVIDER_ID, digest: staged.digest, action: "install" },
					ctx.home,
				);
				activeDigest = staged.digest;
				refreshProviders(host3.host);
				assert.equal(host3.chat.live.supports(HARNESS), true);
				const config3 = resolveHostAgentConfig(host3.host, PROVIDER_ID);
				const resumed = host3.chat.commands.createSession({
					commandId: randomUUID(),
					scopeId,
					harness: HARNESS,
					cwd: ctx.home,
					agentConfigId: config3?.id,
					resume: { harnessSessionId: nativeSessionId },
				});
				await waitUntil(
					"reinstalled session idle",
					() => host3.chat.live.get(resumed.sessionId)?.state.status === "idle",
				);
				await promptAndWait(
					host3,
					resumed.sessionId,
					"back after reinstall",
					"back after reinstall",
				);
				await host3.chat.live.dispose(resumed.sessionId);
				return "chat restored after removal and reinstall";
			},
		);

		await check.check(
			"an unfamiliar plain ACP fixture installs and chats through the host",
			async () => {
				const pkg = join(ctx.scratch, "acp-fixture");
				const script = join(ctx.scratch, "acp-fixture-agent.mjs");
				mkdirSync(pkg, { recursive: true });
				writeFileSync(
					script,
					`import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
	const { method, id } = JSON.parse(line);
	if (id == null) continue;
	const send = (v) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...v }) + "\\n");
	if (method === "session/prompt") send({ method: "session/update", params: { sessionId: "native", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "fixture replied" } } } });
	send({ id, result: method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} } : method === "session/new" ? { sessionId: "native" } : { stopReason: "end_turn" } });
}
`,
				);
				writeFileSync(
					join(pkg, "provider.json"),
					JSON.stringify({
						format: 1,
						api: 1,
						id: "verification.acp",
						harness: "verification-acp",
						binary: "bun",
						engine: { kind: "acp", args: [script], protocolVersion: 1 },
						label: "Verification ACP",
						description: "Scripted ACP fixture for provider verification.",
						version: "1.0.0",
						publisher: "verification",
						access: ["process"],
						capabilities: ["chat"],
					}),
				);
				const staged = await stageProvider(pkg, {
					home: ctx.home,
					trustLocal: true,
				});
				await manageProvider(
					{ id: "verification.acp", digest: staged.digest, action: "install" },
					ctx.home,
				);
				refreshProviders(host3.host);
				assert.equal(
					providerSnapshot(host3.host).providers.find(
						(p) => p.id === "verification.acp",
					)?.state,
					"ready",
				);
				const acpConfig = resolveHostAgentConfig(
					host3.host,
					"verification.acp",
				);
				const created = host3.chat.commands.createSession({
					commandId: randomUUID(),
					scopeId,
					harness: "verification-acp",
					cwd: ctx.home,
					agentConfigId: acpConfig?.id,
				});
				await waitUntil(
					"ACP session idle",
					() => host3.chat.live.get(created.sessionId)?.state.status === "idle",
				);
				await promptAndWait(
					host3,
					created.sessionId,
					"ping",
					"fixture replied",
				);
				await manageProvider(
					{ id: "verification.acp", digest: staged.digest, action: "disable" },
					ctx.home,
				);
				refreshProviders(host3.host);
				assert.equal(host3.chat.live.supports("verification-acp"), false);
				host3.chat.live
					.require(created.sessionId)
					.prompt([{ type: "text", text: "ping again" }], randomUUID());
				await waitUntil(
					"ACP reply after disable",
					() =>
						agentTexts(host3, created.sessionId).filter((t) =>
							t.includes("fixture replied"),
						).length >= 2,
				);
				await host3.chat.live.dispose(created.sessionId);
				assert.equal(
					listProviderLeases(ctx.home).some((l) => l.digest === staged.digest),
					false,
				);
				await manageProvider(
					{ id: "verification.acp", digest: staged.digest, action: "remove" },
					ctx.home,
				);
				refreshProviders(host3.host);
				assert.equal(
					providerForHarness(host3.host, "verification-acp")?.state,
					"unavailable",
				);
				return "ACP fixture replied twice, survived disable live, removed cleanly";
			},
		);
	} finally {
		if (first) await closeHost(first).catch(() => undefined);
		if (second) await closeHost(second).catch(() => undefined);
		if (third) await closeHost(third).catch(() => undefined);
		resetTerminalBaseEnvForTests();
		if (prevHome === undefined) delete process.env.SUPERSET_HOME_DIR;
		else process.env.SUPERSET_HOME_DIR = prevHome;
		if (prevMode === undefined) delete process.env.SUPERSET_HOST_RUN_MODE;
		else process.env.SUPERSET_HOST_RUN_MODE = prevMode;
	}
}
