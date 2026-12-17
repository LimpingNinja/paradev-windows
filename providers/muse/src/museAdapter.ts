import { resolve } from "node:path";
import { z } from "zod";
import type { ChatSelections } from "../../../packages/chat/src/core/config/sessionSelections";
import {
	type AvailableCommand,
	type Decision,
	type DiscoverSessionsResult,
	isHiddenText,
	type SessionConfigOption,
	type SessionState,
	type Turn,
	type UserContent,
} from "../../../packages/chat/src/protocol";
import { EventQueue } from "../../../packages/chat-runtime/src/harness/eventQueue";
import {
	StdioRpcClient,
	type StdioRpcClientOptions,
	StdioRpcError,
	StdioTimeoutError,
	spawnStdioTransport,
} from "../../../packages/chat-runtime/src/harness/stdioRpc";
import { classifyTurnFailure } from "../../../packages/chat-runtime/src/harness/turnFailure";
import type {
	ChatMcpServer,
	DiscoverNativeSessionsInput,
	HarnessAdapter,
	HarnessStartOptions,
	ResolveAttachment,
} from "../../../packages/chat-runtime/src/harness/types";
import { MuseApprovals } from "./approvals";
import { turnInput } from "./input";
import { MuseItems } from "./items";
import { MUSE_START_MODES } from "./modes";
import { type NativeTrustDecision, nativeTrustDecision } from "./trust";
import {
	catalog,
	commandId,
	type Model,
	modeApplied,
	modelOptions,
	modeRead,
	opened,
	record,
	roster,
	session,
	sessionMcpServers,
	skills,
	tokens,
	turnEnd,
} from "./wire";

type MuseOptions = {
	listModelIds?: (cwd: string) => Promise<string[]>;
	fallbackModels?: readonly { id: string; label: string; efforts?: string[] }[];
	launch?: (
		trusted: boolean,
	) => Promise<{ command: string; env?: NodeJS.ProcessEnv }>;
	nativeTrustDecision?: (cwd: string) => NativeTrustDecision | undefined;
	resolveAttachment?: ResolveAttachment;
	/** Host-managed plugin MCP servers for a real session; read at start and resume, never for discovery. */
	pluginMcpServers?: () => ChatMcpServer[];
	createTransport?: StdioRpcClientOptions["createTransport"];
	interruptTimeoutMs?: number;
	steerTimeoutMs?: number;
	modeTimeoutMs?: number;
};

/**
 * A steer whose acknowledgement was lost after dispatch. The prompt may
 * already have been executed, so callers must not resend it as a normal
 * prompt. Steer returns `false` only for an explicit decline.
 */
export class MuseSteerUncertainError extends Error {
	readonly code = "STEER_DELIVERY_UNCERTAIN";
	readonly uncertain = true;
	constructor(cause: unknown) {
		super(
			`Muse steer delivery is uncertain and must not be resent: ${message(cause)}`,
		);
		this.name = "MuseSteerUncertainError";
		this.cause = cause;
	}
}

const modes = MUSE_START_MODES;
function message(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}
function sameWorkspace(root: string | null, cwd: string) {
	if (!root) return false;
	return process.platform === "win32"
		? resolve(root).toLowerCase() === resolve(cwd).toLowerCase()
		: resolve(root) === resolve(cwd);
}

export class MuseAdapter implements HarnessAdapter {
	private readonly queue = new EventQueue();
	private items = new MuseItems();
	private readonly pendingApprovals = new Set<string>();
	private readonly approvals = new MuseApprovals(
		(method, params) => this.command(method, params),
		(event) => {
			this.queue.push(event);
			if (event.kind === "item" && event.item.kind === "approval_request") {
				if (event.item.status === "pending")
					this.pendingApprovals.add(event.item.id);
				else this.pendingApprovals.delete(event.item.id);
				this.publishStatus();
			}
		},
	);
	private client?: StdioRpcClient;
	private ready: Promise<ChatSelections> = Promise.resolve({});
	private sessionId?: string;
	private selections: ChatSelections = {};
	private models: Model[] = [];
	private commands: AvailableCommand[] = [];
	private closed = false;
	private active?: Turn;
	private lastTurnId?: string;
	private nativeTurnId?: string;
	private connection?: Promise<StdioRpcClient>;
	private early: Array<{ method: string; params: Record<string, unknown> }> =
		[];
	private sent = false;
	private sessionMcpGranted = false;
	private cancelling = false;
	private interruptTimer?: ReturnType<typeof setTimeout>;
	private rosterVersion = 0;
	private modeGate: Promise<void> | null = null;
	private readonly issuedModeCommands = new Set<string>();
	private verifiedModeCommandId?: string;

	constructor(private readonly options: MuseOptions = {}) {}

	private connect(cwd: string, trusted = false) {
		this.connection ??= this.launch(cwd, trusted);
		return this.connection;
	}
	private async launch(cwd: string, trusted = false) {
		const launch = await this.options.launch?.(trusted);
		if (this.closed) throw new Error("Muse session closed");
		const client = new StdioRpcClient({
			agentName: "Muse",
			createTransport:
				this.options.createTransport ??
				((handlers) =>
					spawnStdioTransport(
						{
							command: launch?.command ?? "muse",
							args: trusted ? ["serve", "--trust-workspace"] : ["serve"],
							env: this.options.pluginMcpServers
								? {
										...(launch?.env ?? process.env),
										MUSE_EXPERIMENTAL_SESSION_MCP_ADMISSION: "1",
									}
								: launch?.env,
							cwd,
						},
						handlers,
					)),
			onNotification: ({ method, params }) => this.dispatch(method, params),
			onServerRequest: ({ id, method, params }) => {
				if (method === "approval/request" || method === "userInput/request") {
					this.dispatch(
						method === "approval/request"
							? "approval/requested"
							: "userInput/requested",
						params,
					);
					client.respond(id, {});
				} else client.respondWithError(id, -32601, "Unsupported Muse request");
			},
			onDispatchError: (error) => this.notice(message(error), "error"),
			onExit: (code) => {
				if (this.client === client)
					this.fail(new Error(`Muse exited (code ${code ?? "unknown"})`));
			},
		});
		this.client = client;
		const response = await client.request(
			"initialize",
			{
				clientInfo: { name: "paradev", version: "1" },
				capabilities: this.options.pluginMcpServers
					? { requestedCapabilities: ["sessionMcp"], experimentalApi: true }
					: {},
			},
			30000,
		);
		const initialized = z
			.object({
				schema: z.object({ version: z.literal(1) }),
				grantedCapabilities: z.array(z.string()).optional(),
			})
			.parse(response);
		this.sessionMcpGranted =
			initialized.grantedCapabilities?.includes("sessionMcp") ?? false;
		client.notify("initialized", {});
		return client;
	}

	private request(
		method: string,
		params: Record<string, unknown> = {},
		timeout = ["session/start", "session/resume", "session/read"].includes(
			method,
		)
			? 60000
			: 15000,
	) {
		if (!this.client || this.closed)
			return Promise.reject(new Error("Muse is offline"));
		return this.client.request(
			method,
			{ sessionId: this.sessionId, ...params },
			timeout,
		);
	}

	private command(
		method: string,
		params: Record<string, unknown> = {},
		timeout?: number,
	) {
		return this.request(method, { commandId: commandId(), ...params }, timeout);
	}

	private modelFromId(id: string): Model {
		const bundled = this.options.fallbackModels?.find((m) => m.id === id);
		return {
			modelId: id,
			displayLabel: bundled?.label ?? id,
			isDefault: false,
			variants: bundled?.efforts ?? [],
		};
	}
	private async readModels(cwd: string): Promise<Model[]> {
		try {
			return catalog.parse(await this.request("model/list", {}, 8000)).models;
		} catch (error) {
			if (this.closed || !this.options.listModelIds) throw error;
			const ids = await this.options.listModelIds(cwd);
			if (!ids.length) throw error;
			return ids.map((id) => this.modelFromId(id));
		}
	}
	async discoverModels(cwd: string): Promise<SessionConfigOption[]> {
		await this.connect(cwd);
		return modelOptions(await this.readModels(cwd));
	}

	async discoverSessions({
		cwd,
		cursor,
	}: DiscoverNativeSessionsInput): Promise<DiscoverSessionsResult> {
		await this.connect(cwd);
		const result = z
			.object({ sessions: z.array(session), nextCursor: z.string().nullish() })
			.parse(
				await this.request("session/list", {
					sessionId: undefined,
					workspaceRoot: cwd,
					cursor,
					limit: 50,
				}),
			);
		return {
			supported: true,
			nextCursor: result.nextCursor ?? undefined,
			sessions: result.sessions
				.filter((s) => sameWorkspace(s.workspaceRoot, cwd))
				.map((s) => ({
					sessionId: s.sessionId,
					cwd,
					title: s.name ?? s.title ?? s.generatedName ?? s.firstUserPrompt,
					updatedAt: s.updatedAt,
				})),
		};
	}

	start(options: HarnessStartOptions) {
		this.items = new MuseItems({ cwd: options.cwd });
		this.publish({ status: "starting" });
		this.ready = this.open(options).catch((error) => {
			this.fail(error);
			return {};
		});
		return this.queue.iterable();
	}
	startSelections() {
		return this.ready;
	}

	private pluginConfig(trusted: boolean) {
		if (!this.sessionMcpGranted || !this.options.pluginMcpServers) return;
		const mcpServers = sessionMcpServers(this.options.pluginMcpServers());
		if (!mcpServers) return;
		// Selective admission excludes repository MCP servers even in trusted folders.
		return {
			config: trusted
				? { mcpServers }
				: { mcpServers, admitSessionMcpServers: true },
		};
	}

	private async open({
		cwd,
		resume,
		modelId,
		modeId,
		effortId,
		workspaceTrusted,
	}: HarnessStartOptions) {
		const requestedMode = resume ? modeId : (modeId ?? "onRequest");
		if (
			requestedMode !== undefined &&
			!modes.modes.some((m) => m.id === requestedMode)
		)
			throw new Error(`Unknown Muse approval mode: ${requestedMode}`);
		const native = (this.options.nativeTrustDecision ?? nativeTrustDecision)(
			cwd,
		);
		const trusted =
			native === "trusted" ||
			(native === undefined && workspaceTrusted === true);
		await this.connect(cwd, trusted);
		if (resume) {
			const prior = opened.parse(
				await this.request("session/read", {
					sessionId: resume.harnessSessionId,
					excludeItems: true,
				}),
			);
			if (prior.session.sessionId !== resume.harnessSessionId)
				throw new Error("Muse read a different session than requested");
			if (!sameWorkspace(prior.session.workspaceRoot, cwd))
				throw new Error("Muse session belongs to a different workspace");
		}
		const plugin = this.pluginConfig(trusted);
		if (this.closed) return {};
		const openCommandId = commandId();
		this.issuedModeCommands.add(openCommandId);
		const response = opened.parse(
			resume
				? await this.command("session/resume", {
						sessionId: resume.harnessSessionId,
						commandId: openCommandId,
						modelId,
						history: "inline",
						excludeItems: resume.quiet,
						...plugin,
					})
				: await this.command("session/start", {
						workspaceRoot: cwd,
						commandId: openCommandId,
						modelId,
						approvalMode: requestedMode,
						...plugin,
					}),
		);
		const { session: current, history } = response;
		if (resume && current.sessionId !== resume.harnessSessionId)
			throw new Error("Muse resumed a different session than requested");
		this.sessionId = current.sessionId;
		this.verifiedModeCommandId = openCommandId;
		if (current.activeTurnId && !this.active)
			this.adoptTurn(current.activeTurnId);
		// A requested approval mode must be the mode actually running. If the
		// CLI opened the session in another mode (or did not report one), set
		// it explicitly and read it back; never continue with unverified or
		// more permissive privileges than requested.
		if (
			requestedMode !== undefined &&
			current.approvalMode?.mode !== requestedMode
		) {
			const correctionId = commandId();
			this.issuedModeCommands.add(correctionId);
			await this.command("session/setApprovalMode", {
				mode: requestedMode,
				commandId: correctionId,
			});
			const actualMode = await this.readActualMode();
			if (actualMode !== requestedMode)
				throw new Error(
					`Muse did not apply the requested approval mode ${requestedMode} (running ${actualMode ?? "unknown"})`,
				);
			this.verifiedModeCommandId = correctionId;
		}
		this.selections = {
			modelId: current.modelId ?? modelId,
			modeId: requestedMode ?? current.approvalMode?.mode ?? "onRequest",
		};
		if (resume && !resume.quiet && history) {
			if (history.mode === "inline" && history.items) {
				for (const item of history.items) this.replay(item);
			} else this.notice("Muse resumed without the full transcript.", "info");
		}
		const [models, available] = await Promise.all([
			this.readModels(cwd).catch(() => []),
			this.request("skill/list")
				.then((value) => skills.parse(value).skills)
				.catch(() => []),
		]);
		this.models = models.length
			? models
			: (this.options.fallbackModels ?? []).map(({ id }) =>
					this.modelFromId(id),
				);
		this.commands = [
			{ name: "compact", category: "native" },
			...available
				.filter((s) => s.selector !== "compact")
				.map((s) => ({
					name: s.selector,
					description: s.description,
					hint: s.argumentHint,
				})),
		];
		const selected = this.models.find(
			(m) => m.modelId === this.selections.modelId,
		);
		this.selections.effortId =
			effortId && selected?.variants.includes(effortId)
				? effortId
				: (selected?.defaultReasoningEffort ?? undefined);
		this.publish({
			harnessSessionId: this.sessionId,
			availableCommands: this.commands,
			availableModes: modes ? [...modes.modes] : undefined,
		});
		this.publishOptions();
		for (const event of this.early.splice(0))
			this.receive(event.method, event.params);
		if (response.pendingRequests?.length) {
			const pending = z
				.object({ approvals: z.array(record), userInputs: z.array(record) })
				.parse(await this.request("approval/listPending"));
			for (const p of pending.approvals) this.receive("approval/requested", p);
			for (const p of pending.userInputs)
				this.receive("userInput/requested", p);
		}
		this.publishStatus();
		return { ...this.selections };
	}

	private dispatch(method: string, raw: unknown) {
		const parsed = record.safeParse(raw);
		if (!parsed.success || this.closed) return;
		if (!this.sessionId) {
			if (
				method.startsWith("item/") ||
				method.startsWith("turn/") ||
				method.startsWith("approval/") ||
				method.startsWith("userInput/")
			)
				this.early.push({ method, params: parsed.data });
			return;
		}
		this.receive(method, parsed.data);
	}
	private replay(item: Record<string, unknown>) {
		const turnId = typeof item.turnId === "string" ? item.turnId : commandId();
		if (item.kind === "userMessage") {
			if (typeof item.text === "string" && !isHiddenText(item.text))
				this.queue.push({
					kind: "item",
					turnId,
					item: {
						kind: "user_message",
						id: String(item.itemId ?? turnId),
						startedAtMs: Date.parse(String(item.recordedAt)) || Date.now(),
						content: [{ type: "text", text: item.text }],
					},
				});
			return;
		}
		for (const event of this.items.map("item/completed", { item }, turnId))
			this.queue.push(event);
	}

	private adoptTurn(id: string) {
		this.active = { id, status: "running", startedAtMs: Date.now() };
		this.nativeTurnId = id;
		this.sent = true;
		this.queue.push({ kind: "turn", turn: { ...this.active } });
		this.publishStatus();
	}
	private publish(session: Partial<SessionState>) {
		this.queue.push({ kind: "session", session });
	}
	private publishOptions() {
		this.publish({
			modeId: this.selections.modeId,
			modelId: this.selections.modelId,
			configOptions: modelOptions(
				this.models,
				this.selections.modelId,
				this.selections.effortId,
			),
		});
	}
	private publishStatus() {
		this.publish({
			status: this.pendingApprovals.size
				? "awaiting_input"
				: this.active
					? "running"
					: "idle",
		});
	}
	private async readActualMode(): Promise<string | undefined> {
		const verified = modeRead.safeParse(
			await this.request(
				"session/read",
				{ excludeItems: true },
				this.options.modeTimeoutMs,
			),
		);
		if (!verified.success || verified.data.session.sessionId !== this.sessionId)
			return undefined;
		const mode = verified.data.session.approvalMode?.mode;
		return mode && modes.modes.some((m) => m.id === mode) ? mode : undefined;
	}
	async setMode(modeId: string) {
		await this.ready;
		if (!modes.modes.some((m) => m.id === modeId)) return false;
		if (this.closed || !this.sessionId) return false;
		let release!: () => void;
		const gate = new Promise<void>((resolveGate) => {
			release = resolveGate;
		});
		this.modeGate = gate;
		try {
			let actualMode: string | undefined;
			let modeCommandId: string | undefined;
			try {
				const id = commandId();
				modeCommandId = id;
				this.issuedModeCommands.add(id);
				const applied = modeApplied.safeParse(
					await this.command(
						"session/setApprovalMode",
						{ mode: modeId, commandId: id },
						this.options.modeTimeoutMs,
					),
				);
				if (
					applied.success &&
					applied.data.commandId === id &&
					applied.data.effectiveMode.lastCommandId === id &&
					modes.modes.some((m) => m.id === applied.data.effectiveMode.mode)
				)
					actualMode = applied.data.effectiveMode.mode;
			} catch (error) {
				if (error instanceof StdioRpcError) {
					this.notice(
						`Muse refused the approval mode ${modeId} (running ${this.selections.modeId ?? "unknown"})`,
						"error",
					);
					this.publishOptions();
					return false;
				}
				// Lost ack: the change may have been applied. Read it back below.
			}
			// A bare ack does not prove the mode changed; Muse can silently
			// keep the old mode. Only a correlated effectiveMode or a scoped
			// read-back of this session's mode counts.
			actualMode ??= await this.readActualMode().catch(() => undefined);
			if (actualMode === modeId) {
				if (modeCommandId) this.verifiedModeCommandId = modeCommandId;
				this.selections.modeId = modeId;
				this.publishOptions();
				return true;
			}
			if (actualMode !== undefined) {
				this.selections.modeId = actualMode;
				this.publishOptions();
				this.notice(
					`Muse did not apply the requested approval mode ${modeId} (running ${actualMode})`,
					"error",
				);
				return false;
			}
			this.notice(
				`Muse approval mode could not be verified after requesting ${modeId} (running ${this.selections.modeId ?? "unknown"})`,
				"error",
			);
			this.publishOptions();
			return false;
		} finally {
			if (this.modeGate === gate) this.modeGate = null;
			release();
		}
	}
	async setConfigOption(configId: string, value: string) {
		await this.ready;
		if (configId === "mode") return this.setMode(value);
		if (configId === "model") {
			const model = this.models.find((m) => m.modelId === value);
			if (!model) return false;
			await this.command("session/setModel", {
				model: { modelId: value, providerId: model.providerId },
			});
			this.selections.modelId = value;
			this.selections.effortId = model.defaultReasoningEffort ?? undefined;
		} else if (configId === "thought_level") {
			if (
				!this.models
					.find((m) => m.modelId === this.selections.modelId)
					?.variants.includes(value)
			)
				return false;
			this.selections.effortId = value;
		} else return false;
		this.publishOptions();
		return true;
	}
	async fork(cut?: { upToMessageId: string }) {
		if (cut || this.active || !this.sessionId) return null;
		const result = opened.parse(await this.command("session/fork"));
		return result.session.sessionId;
	}

	prompt(content: UserContent[]) {
		if (this.closed || this.active) return;
		const id = commandId();
		this.active = { id, status: "running", startedAtMs: Date.now() };
		this.queue.push({ kind: "turn", turn: { ...this.active } });
		this.publishStatus();
		void this.run(id, content).catch((error) => {
			if (this.active?.id !== id) return;
			if (error instanceof StdioTimeoutError) this.fail(error);
			else this.finish("failed", error);
		});
	}
	private async run(id: string, content: UserContent[]) {
		await this.ready;
		// No new work starts until an in-flight mode change is verified or
		// refused, so a turn never runs under a misreported approval mode.
		if (this.modeGate) await this.modeGate;
		if (this.closed || this.active?.id !== id) return;
		const input = await turnInput(
			content,
			this.options.resolveAttachment,
			new Set(this.commands.map((c) => c.name)),
		);
		if (this.closed || this.active?.id !== id) return;
		if (input.displayText.trim() === "/compact") {
			const result = record.parse(await this.command("session/compact"));
			if (this.active?.id === id) {
				this.notice(
					result.status === "noop"
						? String(result.reason ?? "No compaction needed")
						: "Compaction requested",
					"compaction",
				);
				this.finish("completed");
			}
			return;
		}
		this.sent = true;
		const response = record.parse(
			await this.command("turn/start", {
				...input,
				commandId: id,
				reasoningEffort: this.selections.effortId,
			}),
		);
		if (this.active?.id === id) {
			this.nativeTurnId = z.string().min(1).parse(response.turnId);
			if (this.cancelling && !this.interruptTimer)
				this.interrupt(this.nativeTurnId);
		}
	}

	canSteer() {
		return !!this.nativeTurnId && !this.cancelling;
	}
	async steer(content: UserContent[]) {
		const expectedTurnId = this.nativeTurnId;
		if (!expectedTurnId || !this.canSteer()) return false;
		const { input } = await turnInput(
			content,
			this.options.resolveAttachment,
			new Set(),
		);
		if (this.nativeTurnId !== expectedTurnId) return false;
		try {
			await this.command(
				"turn/steer",
				{
					expectedTurnId,
					input,
					reasoningEffort: this.selections.effortId,
				},
				this.options.steerTimeoutMs,
			);
			return true;
		} catch (error) {
			// An explicit RPC error means Muse answered and declined, so the
			// prompt was not taken and may be sent normally. Anything else
			// (lost ack, closed transport) may mean it already ran.
			if (error instanceof StdioRpcError) return false;
			throw new MuseSteerUncertainError(error);
		}
	}
	cancelTurn() {
		if (!this.active || this.cancelling) return;
		if (!this.sent) {
			this.finish("interrupted");
			return;
		}
		this.cancelling = true;
		if (this.nativeTurnId) this.interrupt(this.nativeTurnId);
	}
	private interrupt(turnId: string) {
		const timeout = this.options.interruptTimeoutMs ?? 5000;
		this.interruptTimer = setTimeout(() => {
			if (this.nativeTurnId !== turnId) return;
			void this.request("session/read", { excludeItems: true }, timeout)
				.then((value) => {
					if (this.nativeTurnId !== turnId) return;
					const { session } = opened.parse(value);
					if (!session.activeTurnId) this.finish("interrupted");
					else {
						this.cancelling = false;
						this.notice("Muse is still stopping. You can retry Stop.", "info");
					}
				})
				.catch((error) => {
					if (this.nativeTurnId === turnId) this.fail(error);
				});
		}, timeout);
		void this.command("turn/interrupt", { turnId }, timeout).catch((error) => {
			if (this.nativeTurnId === turnId) this.fail(error);
		});
	}

	respondToApproval(id: string, decision: Decision) {
		void this.approvals
			.respond(id, decision)
			.catch((error) => this.notice(message(error), "error"));
	}
	private receive(method: string, params: Record<string, unknown>) {
		if (this.closed || !this.sessionId || params.sessionId !== this.sessionId)
			return;
		if (method === "view/gap" || method === "session/closed") {
			this.fail(
				new Error(
					method === "view/gap"
						? "Muse lost part of the event stream. Resume to reload the transcript."
						: "Muse closed this session.",
				),
			);
			return;
		}
		if (method === "turn/started" && typeof params.turnId === "string") {
			if (!this.active) this.adoptTurn(params.turnId);
			else if (params.commandId === this.active.id)
				this.nativeTurnId = params.turnId;
		}
		const item = record.safeParse(params.item).data;
		const turnId =
			typeof params.turnId === "string"
				? params.turnId
				: typeof item?.turnId === "string"
					? item.turnId
					: (this.nativeTurnId ?? this.active?.id ?? this.lastTurnId);
		if (
			method === "session/approvalModeChanged" &&
			typeof params.mode === "string"
		) {
			const changedBy =
				typeof params.commandId === "string" ? params.commandId : undefined;
			if (
				changedBy !== undefined &&
				this.issuedModeCommands.has(changedBy) &&
				changedBy !== this.verifiedModeCommandId
			)
				return;
			this.selections.modeId = params.mode;
			this.publishOptions();
		}
		if (!turnId) return;
		const localId =
			(this.nativeTurnId === turnId ? this.active?.id : undefined) ?? turnId;
		if (method.startsWith("approval/") || method.startsWith("userInput/")) {
			this.approvals.handle(method, params, localId);
			return;
		}
		if (method.startsWith("item/")) {
			if (item?.kind === "userMessage") return;
			if (
				item?.kind === "subagent" &&
				item.controlStatus === "resultReady" &&
				item.status === "inProgress"
			)
				params = { ...params, item: { ...item, status: "completed" } };
			for (const event of this.items.map(method, params, localId))
				this.queue.push(event);
			if (item?.kind === "subagent" || item?.kind === "subagentResult")
				void this.refreshChildren();
			return;
		}
		if (!this.active || this.active.id !== localId) return;
		switch (method) {
			case "session/tokenUsage": {
				const usage = tokens.safeParse(params.usage);
				if (usage.success) {
					const { inputTokens, outputTokens, cachedTokens } = usage.data;
					const previous = this.active.usage;
					this.active.usage = {
						inputTokens: (previous?.inputTokens ?? 0) + inputTokens,
						outputTokens: (previous?.outputTokens ?? 0) + outputTokens,
						cachedInputTokens:
							(previous?.cachedInputTokens ?? 0) + cachedTokens,
					};
					this.queue.push({ kind: "turn", turn: { ...this.active } });
				}
				break;
			}
			case "session/contextUsage":
				if (
					typeof params.usedTokens === "number" &&
					typeof params.windowTokens === "number" &&
					params.windowTokens > 0
				) {
					this.active.sessionUsage = {
						contextUsed: params.usedTokens,
						contextSize: params.windowTokens,
					};
					this.queue.push({ kind: "turn", turn: { ...this.active } });
				}
				break;
			case "turn/completed": {
				const end = turnEnd.parse(params);
				if (end.usage) {
					this.active.usage = {
						inputTokens: end.usage.inputTokens,
						cachedInputTokens: end.usage.cachedTokens,
						outputTokens: end.usage.outputTokens,
					};
				}
				const quota = end.error?.quota;
				if (quota)
					this.publish({
						usageLimit: {
							hitAtMs: Date.now(),
							resetsAtMs: quota.resetsAtMs,
							window: quota.limitKind,
							model: this.selections.modelId,
						},
					});
				const status =
					end.terminal === "completed"
						? "completed"
						: end.terminal === "cancelled" || end.terminal === "interrupted"
							? "interrupted"
							: "failed";
				this.finish(
					status,
					end.error?.message ?? params.reason ?? end.terminal,
					quota
						? "usage_limit"
						: end.error?.kind === "authRequired"
							? "auth"
							: undefined,
				);
				break;
			}
		}
	}

	private async refreshChildren() {
		const version = ++this.rosterVersion;
		const response = await this.request("subagent/list").catch(() => null);
		const parsed = roster.safeParse(response);
		if (!parsed.success || version !== this.rosterVersion) return;
		this.publish({
			backgroundTasks: parsed.data.subagents
				.filter(
					(s) =>
						!s.resultReady &&
						["accepted", "starting", "running"].includes(s.controlStatus),
				)
				.map((s) => ({
					id: s.subagentId,
					kind: "subagent",
					name: s.name ?? s.agentPath,
					detail: s.objective,
					canStop: true,
					canSteer: true,
					startedAtMs: Date.now() - (s.durationMs ?? 0),
				})),
		});
	}
	async stopBackgroundTask(taskId: string) {
		await this.command("subagent/stop", {
			subagentId: this.items.childOf(taskId)?.subagentId ?? taskId,
		});
		await this.refreshChildren();
		return true;
	}
	async steerSubagent(taskId: string, content: UserContent[]) {
		if (content.some((p) => p.type !== "text")) return false;
		const body = content
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("\n");
		await this.command("subagent/sendMessage", {
			subagentId: this.items.childOf(taskId)?.subagentId ?? taskId,
			body,
		});
		return true;
	}

	private finish(
		status: Turn["status"],
		error?: unknown,
		kind?: NonNullable<Turn["error"]>["kind"],
	) {
		if (!this.active) return;
		clearTimeout(this.interruptTimer);
		this.interruptTimer = undefined;
		const turn = this.active;
		this.lastTurnId = turn.id;
		this.nativeTurnId = undefined;
		this.active = undefined;
		this.sent = false;
		this.cancelling = false;
		this.approvals.clear();
		this.pendingApprovals.clear();

		if (status === "failed") {
			const detail = message(error);
			const failure = kind ?? classifyTurnFailure({ message: detail });
			turn.error = {
				message: detail,
				kind: failure,
				...(failure === "auth" ? { loginCommand: "muse login" } : {}),
			};
		}
		this.queue.push({
			kind: "turn",
			turn: { ...turn, status, completedAtMs: Date.now() },
		});
		this.publishStatus();
	}

	private notice(text: string, noticeKind: "error" | "compaction" | "info") {
		this.queue.push({
			kind: "item",
			turnId: this.active?.id ?? commandId(),
			item: {
				kind: "notice",
				id: commandId(),
				startedAtMs: Date.now(),
				noticeKind,
				text,
			},
		});
	}
	private fail(error: unknown) {
		if (this.closed) return;
		if (!this.active || this.cancelling) this.notice(message(error), "error");
		this.finish(this.cancelling ? "interrupted" : "failed", error);
		this.publish({ status: "dead" });
		void this.dispose();
	}
	async dispose() {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.interruptTimer);
		this.issuedModeCommands.clear();
		this.approvals.clear();
		this.queue.close();
		this.items.reset();
		await this.client?.close();
	}
}
