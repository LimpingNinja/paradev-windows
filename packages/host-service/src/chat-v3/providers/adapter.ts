import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	acquireProviderLease,
	type InstalledProvider,
	readProviderStore,
	releaseProviderLease,
} from "@superset/agent-setup";
import {
	meetsMinVersion,
	parseAgentVersion,
} from "@superset/agent-setup/agent-binary";
import {
	createAcpAdapter,
	createProviderWorker,
	type HarnessAdapter,
	type HarnessFactoryOptions,
	queryProviderWorker,
	type ResolveAttachment,
} from "@superset/chat-runtime";
import type { HostDb } from "../../db";
import { resolveHostAgentConfig } from "../../terminal-agents/agent-config";
import { isPretrustedSession } from "../../trpc/router/workspace-creation/shared/seed-agent-trust";
import { agentCliCommand, findOnPath, resolveAgentCli } from "../agentCli";
import { buildChatAgentEnv } from "../agentEnv";
import { storeAgentImage } from "../agentImages";
import type { ChatAgentBridge } from "../chatAgentBridge";
import { pluginMcpServers } from "../pluginMcpServers";
import { subagentServers } from "../subagentServers";
import { resolveProviderCli } from "./windowsCli";

const execFileAsync = promisify(execFile);

const baseVars = new Set([
	"PATH",
	"HOME",
	"USERPROFILE",
	"HOMEDRIVE",
	"HOMEPATH",
	"SYSTEMROOT",
	"WINDIR",
	"APPDATA",
	"LOCALAPPDATA",
	"TEMP",
	"TMP",
	"TMPDIR",
	"SHELL",
	"COMSPEC",
	"PATHEXT",
	"LANG",
	"LANGUAGE",
	"LC_ALL",
	"XDG_CONFIG_HOME",
	"XDG_CACHE_HOME",
	"XDG_DATA_HOME",
	"TERM",
	"PROGRAMFILES",
	"PROGRAMFILES(X86)",
	"PROGRAMDATA",
	"USERNAME",
	"USER",
	"NUMBER_OF_PROCESSORS",
	"PROCESSOR_ARCHITECTURE",
	"NO_COLOR",
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
]);
export function providerEnvironment(
	env: NodeJS.ProcessEnv,
	keys: string[],
	binary: string,
) {
	const allowed = new Set(keys.map((k) => k.toUpperCase()));
	const prefix = binary.replace(/[^A-Za-z0-9]/g, "_").toUpperCase() + "_";
	return Object.fromEntries(
		Object.entries(env).filter(([key, val]) => {
			const k = key.toUpperCase();
			return (
				val !== undefined &&
				(baseVars.has(k) || allowed.has(k) || k.startsWith(prefix)) &&
				!/^(?:NODE_OPTIONS|ELECTRON_|SUPERSET_|PARADEV_)/.test(k)
			);
		}),
	);
}

async function launch(
	db: HostDb,
	p: InstalledProvider,
	o: HarnessFactoryOptions,
	discovery: boolean,
) {
	const m = p.manifest;
	if (o.harness && o.harness !== m.harness)
		throw new Error(
			"This chat is bound to a different provider, so it cannot resume here.",
		);
	const config = o.agentConfigId
		? resolveHostAgentConfig(db, o.agentConfigId)
		: null;
	if (o.agentConfigId && !config)
		throw new Error("The selected provider profile is unavailable.");
	const legacyCustom =
		config?.presetId.startsWith("custom") &&
		(config.command.trim().split(/\s+/)[0] ?? "")
			.split(/[\\/]/)
			.pop()
			?.toLowerCase()
			.replace(/\.(exe|cmd|bat)$/, "") === m.binary.toLowerCase();
	if (config && config.presetId !== m.id && !legacyCustom)
		throw new Error(
			"The selected profile belongs to a different provider, so this chat cannot resume under it. Pick the original profile.",
		);
	const all = await buildChatAgentEnv({
		db,
		cwd: o.cwd,
		workspaceId: o.scopeId,
		terminalId: o.terminalId,
		agentConfigId: o.agentConfigId,
		presetId: m.id,
	});
	const env = providerEnvironment(
		all,
		Object.keys(config?.env ?? {}),
		m.binary,
	);
	let cli: { command: string; env: NodeJS.ProcessEnv };
	let argsPrefix: string[] = [];
	const resolved =
		process.platform === "win32"
			? resolveProviderCli(m.binary, env.PATH)
			: undefined;
	const unsupportedBatch = () =>
		new Error(
			`${m.binary} only provides a Windows batch file, and this provider cannot run it safely, so this chat cannot start. Install a native ${m.binary} program (.exe) and try again.`,
		);
	if (resolved?.kind === "unsupported-batch") throw unsupportedBatch();
	if (resolved?.kind === "npm-shim" && m.engine.kind === "worker")
		throw unsupportedBatch();
	if (m.minVersion) {
		if (resolved?.kind === "npm-shim") {
			let found: string | null = null;
			try {
				const { stdout, stderr } = await execFileAsync(
					resolved.command,
					[...resolved.argsPrefix, "--version"],
					{ env, timeout: 10_000 },
				);
				found = parseAgentVersion(stdout) ?? parseAgentVersion(stderr);
			} catch {
				found = null;
			}
			if (!found || !meetsMinVersion(found, m.minVersion))
				throw new Error(
					found
						? `${m.binary} ${m.minVersion} or newer is needed for chat, and ${found} is installed.`
						: `${m.binary} was not found, so this chat cannot start. Install ${m.binary} ${m.minVersion} or newer and make sure it is on your PATH.`,
				);
			cli = { command: resolved.command, env };
			argsPrefix = resolved.argsPrefix;
		} else {
			cli = await resolveAgentCli({
				binary: m.binary,
				minVersion: m.minVersion,
				env: async () => env,
			});
		}
	} else if (m.engine.kind === "acp" && resolved) {
		if (resolved.kind === "missing")
			throw new Error(
				`${m.binary} was not found, so this chat cannot start. Install ${m.binary} and make sure it is on your PATH.`,
			);
		cli = { command: resolved.command, env };
		argsPrefix = resolved.argsPrefix;
	} else {
		const command = agentCliCommand(m.binary, env);
		if (
			m.engine.kind === "acp" &&
			command === m.binary &&
			!findOnPath(m.binary, env)
		)
			throw new Error(
				`${m.binary} was not found, so this chat cannot start. Install ${m.binary} and make sure it is on your PATH.`,
			);
		cli = { command, env };
	}
	void discovery;
	return {
		...cli,
		argsPrefix,
		entry: join(p.directory, "worker.mjs"),
		cwd: o.cwd,
	};
}

function holdActiveVersion(p: InstalledProvider) {
	const lease = acquireProviderLease(p.manifest.id, p.digest);
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		releaseProviderLease(lease.leaseId);
	};
	try {
		if (
			!readProviderStore().some(
				(active) =>
					active.enabled &&
					active.digest === p.digest &&
					active.manifest.id === p.manifest.id &&
					active.manifest.harness === p.manifest.harness &&
					active.manifest.publisher === p.manifest.publisher,
			)
		) {
			throw new Error(
				"Provider changed. Refresh the provider list and try again.",
			);
		}
		return release;
	} catch (error) {
		release();
		throw error;
	}
}
export function packageAdapter(
	db: HostDb,
	p: InstalledProvider,
	o: HarnessFactoryOptions,
	resolveAttachment: ResolveAttachment,
	agents?: ChatAgentBridge,
): HarnessAdapter {
	const release = holdActiveVersion(p);
	try {
		const owner = instantiateAdapter(db, p, o, resolveAttachment, agents);
		const dispose = owner.dispose.bind(owner);
		owner.dispose = async () => {
			try {
				await dispose();
			} finally {
				release();
			}
		};
		return owner;
	} catch (error) {
		release();
		throw error;
	}
}
function instantiateAdapter(
	db: HostDb,
	p: InstalledProvider,
	o: HarnessFactoryOptions,
	resolveAttachment: ResolveAttachment,
	agents?: ChatAgentBridge,
): HarnessAdapter {
	const m = p.manifest;
	const onSpawn = (pid: number) => agents?.spawned(o.sessionId, pid);
	const servers = () => [
		...(m.capabilities.includes("tools") ? pluginMcpServers() : []),
		...(m.capabilities.includes("delegate") && m.access.includes("delegation")
			? subagentServers(o)
			: []),
	];
	const engine = m.engine;
	if (engine.kind === "acp") {
		return createAcpAdapter({
			command: m.binary,
			cwd: o.cwd,
			resolveAttachment,
			storeImage: storeAgentImage,
			onSpawn,
			pluginMcpServers: servers,
			protocolVersion: engine.protocolVersion,
			defaultModeId: m.startModes?.defaultModeId,
			launch: async () => {
				const launched = await launch(db, p, o, false);
				return {
					...launched,
					args: [...launched.argsPrefix, ...engine.args],
				};
			},
		});
	}
	const workspace = db.query.workspaces
		.findFirst({
			columns: { projectId: true, worktreePath: true },
			where: (w, { and, eq, isNull }) =>
				and(
					eq(w.id, o.scopeId),
					eq(w.worktreePath, o.cwd),
					isNull(w.archivedAt),
				),
		})
		.sync();
	const trustedFolder =
		workspace && isPretrustedSession(workspace.projectId)
			? workspace.worktreePath
			: undefined;
	return lazyWorkerAdapter(async () => {
		const opts = await launch(db, p, o, false);
		return createProviderWorker({
			...opts,
			resolveAttachment,
			pluginMcpServers: servers,
			onSpawn,
		});
	}, trustedFolder);
}

export const MAX_PENDING_PROVIDER_ACTIONS = 32;

export function lazyWorkerAdapter(
	create: () => Promise<HarnessAdapter>,
	trustedFolder?: string,
): HarnessAdapter {
	let adapter: HarnessAdapter | undefined;
	let creating: Promise<HarnessAdapter> | undefined;
	let failure: Error | undefined;
	let disposed = false;
	let started = false;
	let cancelPending = false;
	const pending: Array<(a: HarnessAdapter) => void> = [];
	const closedError = () => new Error("Chat closed during provider startup.");
	const flush = () => {
		if (!adapter || !started) return;
		while (pending.length) {
			const run = pending.shift();
			try {
				run?.(adapter);
			} catch {}
		}
	};
	const ready = (): Promise<HarnessAdapter> => {
		if (adapter) return Promise.resolve(adapter);
		if (disposed) return Promise.reject(closedError());
		if (failure) return Promise.reject(failure);
		creating ??= create().then(
			(created) => {
				if (disposed) {
					void created.dispose().catch(() => undefined);
					throw closedError();
				}
				adapter = created;
				flush();
				return created;
			},
			(error: unknown) => {
				failure =
					error instanceof Error
						? error
						: new Error("Provider failed to start.");
				pending.length = 0;
				throw failure;
			},
		);
		return creating;
	};
	const enqueue = (run: (a: HarnessAdapter) => void) => {
		if (adapter && started) {
			run(adapter);
			return;
		}
		if (disposed) throw closedError();
		if (failure) throw failure;
		if (pending.length >= MAX_PENDING_PROVIDER_ACTIONS)
			throw new Error(
				"Provider is still starting and its queue is full. Try again in a moment.",
			);
		pending.push(run);
		void ready().catch(() => undefined);
	};
	return {
		async *start(options) {
			const worker = await ready();
			const stream = worker.start({
				...options,
				workspaceTrusted: trustedFolder === options.cwd || undefined,
			});
			started = true;
			flush();
			if (cancelPending) {
				cancelPending = false;
				worker.cancelTurn();
			}
			yield* stream;
		},
		prompt: (content) => enqueue((a) => a.prompt(content)),
		cancelTurn() {
			if (disposed || failure) return;
			if (adapter && started) {
				adapter.cancelTurn();
				return;
			}
			cancelPending = true;
			void ready().catch(() => undefined);
		},
		respondToApproval: (id, decision) =>
			enqueue((a) => a.respondToApproval(id, decision)),
		async setMode(mode) {
			return (await ready()).setMode(mode);
		},
		canSteer: () => adapter?.canSteer?.() ?? false,
		async steer(content) {
			return (await ready()).steer?.(content) ?? false;
		},
		async setConfigOption(id, value) {
			return (await ready()).setConfigOption?.(id, value) ?? false;
		},
		async startSelections() {
			return (await ready()).startSelections?.() ?? {};
		},
		async fork(cut) {
			return (await ready()).fork?.(cut) ?? null;
		},
		async stopBackgroundTask(id) {
			return (await ready()).stopBackgroundTask?.(id) ?? false;
		},
		async steerSubagent(id, content) {
			return (await ready()).steerSubagent?.(id, content) ?? false;
		},
		async backgroundSubagent(id) {
			return (await ready()).backgroundSubagent?.(id) ?? false;
		},
		async discoverModels(cwd) {
			return (await ready()).discoverModels?.(cwd) ?? [];
		},
		async discoverSessions(input) {
			return (
				(await ready()).discoverSessions?.(input) ?? {
					supported: false,
					sessions: [],
				}
			);
		},
		async dispose() {
			disposed = true;
			pending.length = 0;
			if (creating && !adapter) await creating.catch(() => undefined);
			await adapter?.dispose();
		},
	};
}

export async function queryPackage(
	db: HostDb,
	p: InstalledProvider,
	method: "models" | "quota" | "history",
	opts?: HarnessFactoryOptions,
	params?: Record<string, unknown>,
) {
	const options = opts ?? {
		sessionId: `model-discovery-${method}`,
		scopeId: "",
		harness: p.manifest.harness,
		cwd: homedir(),
	};
	const release = holdActiveVersion(p);
	try {
		return await queryProviderWorker(
			{
				...(await launch(db, p, options, true)),
				resolveAttachment: async () => null,
				pluginMcpServers: () => [],
			},
			method,
			params,
		);
	} finally {
		release();
	}
}
