import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type {
	Decision,
	DiscoverSessionsResult,
	SessionConfigOption,
	UserContent,
} from "@superset/chat/protocol";
import type {
	AdapterEvent,
	ChatMcpServer,
	DiscoverNativeSessionsInput,
	HarnessAdapter,
	HarnessStartOptions,
	ResolveAttachment,
} from "../harness/types";
import {
	DEFAULT_PROVIDER_WORKER_LIMITS,
	encodeFrame,
	errorMessage,
	type HelloResult,
	historyFrameOptions,
	isRecord,
	LineSplitter,
	PROVIDER_WORKER_API_MAX,
	PROVIDER_WORKER_API_MIN,
	ProviderWorkerError,
	type ProviderWorkerLimits,
	parseFrameLine,
	RPC_INTERNAL_ERROR,
	RPC_INVALID_PARAMS,
	RPC_METHOD_NOT_FOUND,
	RPC_OVERLOADED,
	RPC_TIMEOUT,
	type RpcId,
	validateAdapterEvent,
	validateAttachmentPart,
	validateBoundedJson,
	validateConfigOptions,
	validateDiscoverSessions,
	validateHelloResult,
	validateHistoryResult,
	validateMcpServers,
	validateResolvedAttachment,
	type WorkerFrame,
	WorkerMethod,
} from "./protocol";

export type ProviderWorkerOptions = {
	entry: string;
	command: string;
	env: NodeJS.ProcessEnv;
	cwd: string;
	resolveAttachment?: ResolveAttachment;
	pluginMcpServers?: () => ChatMcpServer[];
	onSpawn?: (pid: number) => void;
	runtime?: string;
	runtimeArgs?: string[];
	limits?: Partial<ProviderWorkerLimits>;
	killGraceMs?: number;
	handshakeTimeoutMs?: number;
	queryTimeoutMs?: number;
};

const DEFAULT_KILL_GRACE_MS = 2000;
const HOST_FEATURES = ["event", "resolveAttachment", "pluginMcpServers"];

type Pending = {
	method: string;
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

type ConnectionHandlers = {
	onEvent: (event: AdapterEvent) => void;
	onFatal: (error: Error) => void;
	onEnded: () => void;
};

function positiveMs(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) && value > 0
		? value
		: fallback;
}

function truncate(value: string, max: number): string {
	return value.length > max ? value.slice(0, max) : value;
}

type KillTarget = { pid: number | undefined; spawnedAtMs: number };

function sweepDescendantsWindows(target: KillTarget): void {
	if (target.pid === undefined) return;
	const root = Math.trunc(target.pid);
	if (!Number.isSafeInteger(root) || root <= 0) return;
	const notBeforeMs = target.spawnedAtMs - 5000;
	const script = [
		"$all=@{}; $kids=@{}",
		"Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId]=$_; $p=[int]$_.ParentProcessId; if(-not $kids.ContainsKey($p)){$kids[$p]=@()}; $kids[$p]+=[int]$_.ProcessId }",
		`$front=@(${root}); $seen=@{${root}=$true}; $order=@()`,
		"while($front.Count -gt 0){ $next=@(); foreach($id in $front){ foreach($kid in @($kids[$id])){ if(-not $seen.ContainsKey($kid)){ $seen[$kid]=$true; $order+=$kid; $next+=$kid } } }; $front=$next }",
		`$floor=([DateTimeOffset]::FromUnixTimeMilliseconds(${notBeforeMs})).LocalDateTime`,
		"[array]::Reverse($order); foreach($id in $order){ $proc=$all[$id]; if($proc -and $proc.CreationDate -ge $floor){ Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }",
	].join("; ");
	try {
		const sweeper = spawn(
			"powershell.exe",
			[
				"-NoProfile",
				"-NonInteractive",
				"-ExecutionPolicy",
				"Bypass",
				"-Command",
				script,
			],
			{ stdio: "ignore", windowsHide: true },
		);
		sweeper.on("error", () => undefined);
		sweeper.unref();
	} catch {}
}

function killTree(child: ChildProcess, spawnedAtMs: number): void {
	const pid = child.pid;
	const exited = child.exitCode !== null || child.signalCode !== null;
	if (pid === undefined) {
		if (!exited) {
			try {
				child.kill("SIGKILL");
			} catch {}
		}
		return;
	}
	if (process.platform === "win32") {
		if (exited) {
			sweepDescendantsWindows({ pid, spawnedAtMs });
			return;
		}
		try {
			const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
			killer.on("error", () => {
				try {
					child.kill("SIGKILL");
				} catch {}
			});
		} catch {
			try {
				child.kill("SIGKILL");
			} catch {}
		}
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		if (!exited) {
			try {
				child.kill("SIGKILL");
			} catch {}
		}
	}
}

export class WorkerConnection {
	readonly exited: Promise<void>;
	private readonly child: ChildProcess;
	private readonly pending = new Map<RpcId, Pending>();
	private readonly limits: ProviderWorkerLimits;
	private nextId = 1;
	private closed = false;
	private faulted = false;
	private resolveExited: () => void = () => {};
	helloResult: HelloResult | null = null;
	private readonly spawnedAtMs = Date.now();
	private spawnErrorCode: string | null = null;
	private helloDone = false;
	private sessionBound = false;
	private readonly preHelloFrames: WorkerFrame[] = [];
	private fatalError: Error | null = null;
	private endedReceived = false;
	private readonly reverseInFlight = new Set<RpcId>();
	private readonly timedOutIds: RpcId[] = [];
	private readonly timedOutSet = new Set<RpcId>();

	constructor(
		private readonly options: ProviderWorkerOptions,
		private readonly handlers: ConnectionHandlers,
	) {
		this.limits = {
			...DEFAULT_PROVIDER_WORKER_LIMITS,
			...(options.limits ?? {}),
		};
		this.exited = new Promise<void>((resolve) => {
			this.resolveExited = resolve;
		});
		const runtime = options.runtime ?? process.execPath;
		this.child = spawn(
			runtime,
			[...(options.runtimeArgs ?? []), options.entry],
			{
				cwd: options.cwd,
				env: { ...options.env, ELECTRON_RUN_AS_NODE: "1" },
				stdio: ["pipe", "pipe", "pipe"],
				detached: process.platform !== "win32",
				windowsHide: true,
			},
		);
		if (this.child.pid !== undefined) options.onSpawn?.(this.child.pid);

		const splitter = new LineSplitter(this.limits);
		this.child.stdout?.setEncoding("utf8");
		this.child.stdout?.on("error", () => undefined);
		this.child.stdout?.on("data", (chunk: string) => {
			if (this.faulted) return;
			let lines: string[];
			try {
				lines = splitter.push(chunk);
			} catch (error) {
				this.fault(
					new Error(`provider worker protocol fault: ${errorMessage(error)}`),
					true,
				);
				return;
			}
			for (const line of lines) {
				this.receive(line);
				if (this.faulted) return;
			}
		});
		this.child.stderr?.setEncoding("utf8");
		this.child.stderr?.on("error", () => undefined);
		this.child.stderr?.on("data", () => undefined);
		this.child.stdin?.on("error", () => undefined);
		this.child.on("error", (error) => {
			const code = (error as NodeJS.ErrnoException).code;
			this.spawnErrorCode = typeof code === "string" ? code : null;
			this.handleExit(null, null);
		});
		this.child.on("exit", (code, signal) => this.handleExit(code, signal));
	}

	get pid(): number | undefined {
		return this.child.pid;
	}

	get isClosed(): boolean {
		return this.closed;
	}

	bindSession(): void {
		this.sessionBound = true;
	}

	async hello(): Promise<HelloResult> {
		const nonce = randomUUID();
		const result = await this.request(WorkerMethod.hello, {
			apiMin: PROVIDER_WORKER_API_MIN,
			apiMax: PROVIDER_WORKER_API_MAX,
			nonce,
			command: this.options.command,
			cwd: this.options.cwd,
			mcpServers: this.mcpSnapshot(),
			features: HOST_FEATURES,
		});
		try {
			this.helloResult = validateHelloResult(result, nonce);
			this.helloDone = true;
		} catch (error) {
			const failure = error instanceof Error ? error : new Error(String(error));
			this.fault(failure, true);
			throw failure;
		}
		for (const frame of this.preHelloFrames.splice(0)) {
			this.receiveMethod(frame);
			if (this.faulted) {
				throw this.fatalError ?? new Error("provider worker faulted");
			}
		}
		return this.helloResult;
	}

	mcpSnapshot(): ChatMcpServer[] {
		return validateMcpServers(this.options.pluginMcpServers?.() ?? []);
	}

	request(method: string, params?: unknown): Promise<unknown> {
		if (this.closed) {
			return Promise.reject(
				new Error(`provider worker closed before ${method}`),
			);
		}
		if (this.pending.size >= this.limits.maxPendingRequests) {
			return Promise.reject(
				new Error(`too many pending provider worker requests (${method})`),
			);
		}
		if (method === WorkerMethod.start) this.sessionBound = true;
		const id = `h:${this.nextId++}`;
		const faulting =
			method === WorkerMethod.hello ||
			method === WorkerMethod.models ||
			method === WorkerMethod.quota ||
			method === WorkerMethod.history;
		const discover =
			method === WorkerMethod.discoverModels ||
			method === WorkerMethod.discoverSessions;
		const selection =
			method === WorkerMethod.setMode ||
			method === WorkerMethod.setConfigOption;
		const timeoutMs =
			method === WorkerMethod.hello
				? positiveMs(this.options.handshakeTimeoutMs, 15_000)
				: faulting || discover || selection
					? positiveMs(this.options.queryTimeoutMs, 20_000)
					: undefined;
		return new Promise((resolve, reject) => {
			const timer =
				timeoutMs === undefined
					? undefined
					: setTimeout(() => {
							const entry = this.pending.get(id);
							if (!entry) return;
							const failure = new ProviderWorkerError(
								RPC_TIMEOUT,
								`Provider did not answer ${method}.`,
							);
							if (faulting) {
								this.fault(failure, true);
								return;
							}
							this.pending.delete(id);
							this.rememberTimedOut(id);
							entry.reject(failure);
						}, timeoutMs);
			timer?.unref?.();
			this.pending.set(id, {
				method,
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			try {
				this.write({ jsonrpc: "2.0", id, method, params: params ?? {} });
			} catch (error) {
				this.pending.delete(id);
				clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	private rememberTimedOut(id: RpcId): void {
		this.timedOutIds.push(id);
		this.timedOutSet.add(id);
		while (this.timedOutIds.length > 1024) {
			const dropped = this.timedOutIds.shift();
			if (dropped !== undefined) this.timedOutSet.delete(dropped);
		}
	}

	notify(method: string, params?: unknown): void {
		if (this.closed) return;
		try {
			this.write({ jsonrpc: "2.0", method, params: params ?? {} });
		} catch {}
	}

	closeInput(): void {
		try {
			this.child.stdin?.end();
		} catch {}
	}

	private exitSweepDone = false;

	kill(): void {
		const exited =
			this.child.exitCode !== null || this.child.signalCode !== null;
		if (exited) {
			if (this.exitSweepDone) return;
			this.exitSweepDone = true;
		}
		killTree(this.child, this.spawnedAtMs);
	}

	fault(error: Error, killWorker: boolean): void {
		if (this.faulted) return;
		this.faulted = true;
		this.fatalError = error;
		this.preHelloFrames.length = 0;
		this.closed = true;
		this.rejectAll(error);
		if (killWorker) this.kill();
		this.handlers.onFatal(error);
	}

	private write(frame: WorkerFrame): void {
		const line = encodeFrame(frame, this.limits);
		const input = this.child.stdin;
		if (
			!input?.writable ||
			input.writableLength + Buffer.byteLength(line) >
				2 * this.limits.maxFrameBytes
		) {
			const error = new ProviderWorkerError(
				RPC_OVERLOADED,
				"Provider input stream is closed or overloaded.",
			);
			this.fault(error, true);
			throw error;
		}
		input.write(`${line}\n`);
	}

	private parseReceivedLine(line: string): WorkerFrame {
		let bounds = {};
		if (Buffer.byteLength(line, "utf8") <= this.limits.maxFrameBytes) {
			try {
				const peek: unknown = JSON.parse(line);
				if (isRecord(peek) && peek.id !== undefined) {
					const id = peek.id as RpcId;
					if (this.pending.get(id)?.method === WorkerMethod.history) {
						bounds = historyFrameOptions(this.limits);
					}
				}
			} catch {}
		}
		return parseFrameLine(line, this.limits, bounds);
	}

	private receive(line: string): void {
		let frame: WorkerFrame;
		try {
			frame = this.parseReceivedLine(line);
		} catch (error) {
			this.fault(
				new Error(`provider worker protocol fault: ${errorMessage(error)}`),
				true,
			);
			return;
		}
		if (frame.method !== undefined) {
			this.receiveMethod(frame);
			return;
		}
		if (frame.id === undefined) {
			this.fault(
				new Error("provider worker protocol fault: frame has no id or method"),
				true,
			);
			return;
		}
		const entry = this.pending.get(frame.id);
		if (!entry) {
			if (this.timedOutSet.has(frame.id)) return;
			this.fault(
				new Error(
					`provider worker protocol fault: unknown response id ${String(frame.id)}`,
				),
				true,
			);
			return;
		}
		this.pending.delete(frame.id);
		if (frame.error) {
			entry.reject(
				new ProviderWorkerError(
					frame.error.code,
					`${entry.method}: ${truncate(frame.error.message, 1024)}`,
				),
			);
			return;
		}
		entry.resolve(frame.result);
	}

	private receiveMethod(frame: WorkerFrame): void {
		const method = frame.method as string;
		if (!this.helloDone) {
			if (this.preHelloFrames.length >= this.limits.maxQueuedEvents) {
				this.fault(
					new Error(
						"provider worker protocol fault: too many frames before hello completed",
					),
					true,
				);
				return;
			}
			this.preHelloFrames.push(frame);
			return;
		}
		if (frame.id === undefined) {
			if (!this.helloDone || !this.sessionBound) {
				this.fault(
					new Error(
						`provider worker protocol fault: ${method} before the session was bound`,
					),
					true,
				);
				return;
			}
			if (this.endedReceived) return;
			if (method === WorkerMethod.event) {
				try {
					if (!isRecord(frame.params)) {
						throw new ProviderWorkerError(
							RPC_INVALID_PARAMS,
							"event params must be an object",
						);
					}
					this.handlers.onEvent(validateAdapterEvent(frame.params.event));
				} catch (error) {
					this.fault(
						new Error(`provider worker protocol fault: ${errorMessage(error)}`),
						true,
					);
				}
				return;
			}
			if (method === WorkerMethod.fatal) {
				const message =
					isRecord(frame.params) && typeof frame.params.message === "string"
						? frame.params.message
						: "provider worker failed";
				this.fault(new Error(truncate(message, 512)), true);
				return;
			}
			if (method === WorkerMethod.ended) {
				this.endedReceived = true;
				this.handlers.onEnded();
				return;
			}
			this.fault(
				new Error(
					`provider worker protocol fault: unexpected notification ${method}`,
				),
				true,
			);
			return;
		}
		const id = frame.id;
		if (!this.helloDone) {
			this.fault(
				new Error(
					`provider worker protocol fault: ${method} before hello completed`,
				),
				true,
			);
			return;
		}
		if (this.reverseInFlight.has(id) || this.reverseInFlight.size >= 32) {
			this.respondError(
				id,
				new ProviderWorkerError(
					RPC_OVERLOADED,
					"too many concurrent host requests",
				),
			);
			return;
		}
		this.reverseInFlight.add(id);
		void this.answerReverse(id, method, frame.params).finally(() => {
			this.reverseInFlight.delete(id);
		});
	}

	private async answerReverse(
		id: RpcId,
		method: string,
		params: unknown,
	): Promise<void> {
		try {
			if (method === WorkerMethod.resolveAttachment) {
				if (!isRecord(params)) {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"attachment params must be an object",
					);
				}
				const part = validateAttachmentPart(params.part);
				const resolved = this.options.resolveAttachment
					? await this.options.resolveAttachment(part)
					: null;
				const checked = validateResolvedAttachment(resolved, this.limits);
				this.respond(id, checked);
				return;
			}
			if (method === WorkerMethod.pluginMcpServers) {
				this.respond(id, this.mcpSnapshot());
				return;
			}
			this.respondError(
				id,
				new ProviderWorkerError(
					RPC_METHOD_NOT_FOUND,
					`host does not provide ${method}`,
				),
			);
		} catch (error) {
			this.respondError(
				id,
				error instanceof ProviderWorkerError
					? error
					: new ProviderWorkerError(RPC_INTERNAL_ERROR, errorMessage(error)),
			);
		}
	}

	private respond(id: RpcId, result: unknown): void {
		if (this.closed) return;
		try {
			validateBoundedJson(result, "result");
			this.write({ jsonrpc: "2.0", id, result });
		} catch (error) {
			this.respondError(
				id,
				new ProviderWorkerError(RPC_INTERNAL_ERROR, errorMessage(error)),
			);
		}
	}

	private respondError(id: RpcId, error: ProviderWorkerError): void {
		if (this.closed) return;
		try {
			this.write({
				jsonrpc: "2.0",
				id,
				error: { code: error.rpcCode, message: error.message },
			});
		} catch {}
	}

	private handleExit(code: number | null, signal: string | null): void {
		this.resolveExited();
		this.kill();
		if (this.faulted) return;
		this.preHelloFrames.length = 0;
		this.closed = true;
		const error =
			this.spawnErrorCode && this.child.pid === undefined
				? new Error(`provider worker failed to start (${this.spawnErrorCode})`)
				: new Error(
						`provider worker exited (code ${code ?? "null"}, signal ${signal ?? "null"})`,
					);
		this.faulted = true;
		this.fatalError = error;
		this.rejectAll(error);
		this.handlers.onFatal(error);
	}

	private rejectAll(error: Error): void {
		for (const [id, entry] of [...this.pending]) {
			this.pending.delete(id);
			entry.reject(error);
		}
	}

	markClosing(): void {
		this.closed = true;
	}
}

class ProviderWorkerAdapter implements HarnessAdapter {
	private connection: WorkerConnection | null = null;
	private ready: Promise<void> | null = null;
	private startAck: Promise<void> | null = null;
	private readonly bufferedEvents: AdapterEvent[] = [];
	private eventWaiter: (() => void) | null = null;
	private streamEnded = false;
	private streamFailure: Error | null = null;
	private readonly queuedPrompts: UserContent[][] = [];
	private startCalled = false;
	private disposed = false;
	private disposePromise: Promise<void> | null = null;
	private turnRunning = false;
	private readonly limits: ProviderWorkerLimits;

	constructor(private readonly options: ProviderWorkerOptions) {
		this.limits = {
			...DEFAULT_PROVIDER_WORKER_LIMITS,
			...(options.limits ?? {}),
		};
	}

	start(options: HarnessStartOptions): AsyncIterable<AdapterEvent> {
		if (this.startCalled)
			throw new Error("provider worker session already started");
		this.startCalled = true;
		this.connection?.bindSession();
		this.startAck = (async () => {
			const connection = await this.ensureConnection();
			if (this.disposed) throw new Error("provider worker is disposed");
			await connection.request(WorkerMethod.start, {
				options,
				mcpServers: connection.mcpSnapshot(),
			});
			this.ackDone = true;
			for (const content of this.queuedPrompts.splice(0)) {
				this.sendPrompt(connection, content);
			}
		})();
		this.startAck.catch((error: unknown) => {
			this.failStream(
				error instanceof Error ? error : new Error(String(error)),
			);
		});
		return { [Symbol.asyncIterator]: () => this.iterate() };
	}

	prompt(content: UserContent[]): void {
		if (this.disposed) throw new Error("provider worker is disposed");
		if (this.streamFailure) throw this.streamFailure;
		if (!this.startCalled)
			throw new Error("provider worker session not started");
		if (this.connection && this.startAckSettled()) {
			this.sendPrompt(this.connection, content);
			return;
		}
		if (this.queuedPrompts.length >= this.limits.maxPendingPrompts) {
			throw new Error(
				"too many prompts waiting for the provider worker to start",
			);
		}
		this.queuedPrompts.push(content);
	}

	cancelTurn(): void {
		if (this.disposed || this.streamFailure) return;
		if (!this.startAckSettled()) {
			if (this.queuedPrompts.length === 0) return;
			this.queuedPrompts.shift();
			const turnId = `provider-worker-cancelled:${randomUUID()}`;
			const startedAtMs = Date.now();
			this.pushEvent({
				kind: "turn",
				turn: { id: turnId, status: "running", startedAtMs },
			});
			this.pushEvent({
				kind: "turn",
				turn: {
					id: turnId,
					status: "interrupted",
					startedAtMs,
					completedAtMs: Date.now(),
				},
			});
			return;
		}
		this.connection?.notify(WorkerMethod.cancelTurn);
	}

	canSteer(): boolean {
		return this.turnRunning && !this.disposed && !this.streamFailure;
	}

	async steer(content: UserContent[]): Promise<boolean> {
		const connection = await this.ensureConnection();
		await this.startAck;
		const result = await connection
			.request(WorkerMethod.steer, { content })
			.catch((error: unknown) => {
				if (
					error instanceof ProviderWorkerError &&
					error.rpcCode === RPC_METHOD_NOT_FOUND
				) {
					return false;
				}
				throw error;
			});
		return result === true;
	}

	respondToApproval(approvalId: string, decision: Decision): void {
		if (this.disposed) throw new Error("provider worker is disposed");
		if (this.streamFailure) throw this.streamFailure;
		if (!this.connection)
			throw new Error("provider worker session not started");
		this.trackCommand(
			this.connection.request(WorkerMethod.respondToApproval, {
				approvalId,
				decision,
			}),
		);
	}

	private sendPrompt(
		connection: WorkerConnection,
		content: UserContent[],
	): void {
		this.trackCommand(connection.request(WorkerMethod.prompt, { content }));
	}

	private trackCommand(command: Promise<unknown>): void {
		command.catch((error: unknown) => {
			if (this.disposed) return;
			const failure = error instanceof Error ? error : new Error(String(error));
			this.connection?.fault(failure, true);
		});
	}

	async setMode(modeId: string): Promise<boolean> {
		const connection = await this.ensureConnection();
		await this.startAck;
		const result = await connection.request(WorkerMethod.setMode, { modeId });
		return result === true;
	}

	async startSelections(): Promise<{
		modelId?: string;
		effortId?: string;
		modeId?: string;
		fast?: string;
	}> {
		const connection = await this.ensureConnection();
		const result = await connection.request(WorkerMethod.startSelections);
		validateBoundedJson(result, "start selections");
		return isRecord(result) ? result : {};
	}

	async setConfigOption(configId: string, value: string): Promise<boolean> {
		const connection = await this.ensureConnection();
		await this.startAck;
		const result = await connection
			.request(WorkerMethod.setConfigOption, { configId, value })
			.catch((error: unknown) => {
				if (
					error instanceof ProviderWorkerError &&
					error.rpcCode === RPC_METHOD_NOT_FOUND
				) {
					return false;
				}
				throw error;
			});
		return result === true;
	}

	async fork(cut?: { upToMessageId: string }): Promise<string | null> {
		const connection = await this.ensureConnection();
		await this.startAck;
		const result = await connection
			.request(WorkerMethod.fork, cut ? { cut } : {})
			.catch((error: unknown) => {
				if (
					error instanceof ProviderWorkerError &&
					error.rpcCode === RPC_METHOD_NOT_FOUND
				) {
					return null;
				}
				throw error;
			});
		return typeof result === "string" && result.length > 0 ? result : null;
	}

	async stopBackgroundTask(taskId: string): Promise<boolean> {
		const connection = await this.ensureConnection();
		await this.startAck;
		const result = await connection.request(WorkerMethod.stopBackgroundTask, {
			taskId,
		});
		return result === true;
	}

	async steerSubagent(
		taskId: string,
		content: UserContent[],
	): Promise<boolean> {
		const connection = await this.ensureConnection();
		await this.startAck;
		const result = await connection.request(WorkerMethod.steerSubagent, {
			taskId,
			content,
		});
		return result === true;
	}

	async backgroundSubagent(taskId: string): Promise<boolean> {
		const connection = await this.ensureConnection();
		await this.startAck;
		const result = await connection.request(WorkerMethod.backgroundSubagent, {
			taskId,
		});
		return result === true;
	}

	async discoverModels(cwd: string): Promise<SessionConfigOption[]> {
		const connection = await this.ensureConnection();
		const result = await connection.request(WorkerMethod.discoverModels, {
			cwd,
		});
		return validateConfigOptions(result);
	}

	async discoverSessions(
		input: DiscoverNativeSessionsInput,
	): Promise<DiscoverSessionsResult> {
		const connection = await this.ensureConnection();
		const result = await connection.request(
			WorkerMethod.discoverSessions,
			input,
		);
		return validateDiscoverSessions(result);
	}

	dispose(): Promise<void> {
		this.disposePromise ??= this.disposeOnce();
		return this.disposePromise;
	}

	private async disposeOnce(): Promise<void> {
		this.disposed = true;
		this.queuedPrompts.length = 0;
		const connection = this.connection;
		if (!connection) {
			this.endStream();
			return;
		}
		const graceMs = positiveMs(this.options.killGraceMs, DEFAULT_KILL_GRACE_MS);
		const afterGrace = (): Promise<void> =>
			new Promise((resolve) => {
				const timer = setTimeout(resolve, graceMs);
				timer.unref?.();
			});
		try {
			await Promise.race([
				connection
					.request(WorkerMethod.dispose)
					.then(() => undefined)
					.catch(() => undefined),
				connection.exited,
				afterGrace(),
			]);
			connection.closeInput();
			await Promise.race([connection.exited, afterGrace()]);
			connection.kill();
			await Promise.race([connection.exited, afterGrace()]);
		} finally {
			this.endStream();
		}
	}

	private startAckSettled(): boolean {
		return this.ackDone;
	}

	private ackDone = false;

	private async ensureConnection(): Promise<WorkerConnection> {
		if (this.disposed) throw new Error("provider worker is disposed");
		if (this.streamFailure) throw this.streamFailure;
		this.ready ??= (async () => {
			const connection = new WorkerConnection(this.options, {
				onEvent: (event) => this.pushEvent(event),
				onFatal: (error) => {
					if (!this.disposed) this.failStream(error);
				},
				onEnded: () => {
					if (!this.disposed) this.endStream();
				},
			});
			this.connection = connection;
			if (this.startCalled) connection.bindSession();
			await connection.hello();
		})();
		await this.ready;
		return this.connection as WorkerConnection;
	}

	private pushEvent(event: AdapterEvent): void {
		if (this.streamEnded || this.streamFailure || this.disposed) return;
		if (event.kind === "turn")
			this.turnRunning = event.turn.status === "running";
		if (this.bufferedEvents.length >= this.limits.maxQueuedEvents) {
			const error = new Error(
				"provider worker sent events faster than the host can consume them",
			);
			this.failStream(error);
			this.connection?.fault(error, true);
			return;
		}
		this.bufferedEvents.push(event);
		this.wake();
	}

	private failStream(error: Error): void {
		if (this.streamFailure || this.streamEnded) return;
		this.streamFailure = error;
		this.wake();
	}

	private endStream(): void {
		if (this.streamEnded) return;
		this.streamEnded = true;
		this.wake();
	}

	private wake(): void {
		const waiter = this.eventWaiter;
		this.eventWaiter = null;
		waiter?.();
	}

	private async *iterate(): AsyncGenerator<AdapterEvent> {
		for (;;) {
			const next = this.bufferedEvents.shift();
			if (next) {
				yield next;
				continue;
			}
			if (this.streamFailure) throw this.streamFailure;
			if (this.streamEnded) return;
			await new Promise<void>((resolve) => {
				this.eventWaiter = resolve;
			});
		}
	}
}

export function createProviderWorker(
	options: ProviderWorkerOptions,
): HarnessAdapter {
	return new ProviderWorkerAdapter(options);
}

export async function queryProviderWorker(
	options: ProviderWorkerOptions,
	method: "models" | "quota" | "history",
	params?: Record<string, unknown>,
): Promise<unknown> {
	let fatal: Error | null = null;
	const connection = new WorkerConnection(options, {
		onEvent: () => {
			fatal = new Error("provider worker sent a session event during a query");
			connection.fault(fatal, true);
		},
		onFatal: (error) => {
			fatal ??= error;
		},
		onEnded: () => undefined,
	});
	const graceMs = positiveMs(options.killGraceMs, DEFAULT_KILL_GRACE_MS);
	try {
		await connection.hello();
		const result = await connection.request(method, params ?? {});
		if (method === "history") {
			return validateHistoryResult(result, {
				...DEFAULT_PROVIDER_WORKER_LIMITS,
				...(options.limits ?? {}),
			});
		}
		validateBoundedJson(result, `${method} result`);
		return result;
	} finally {
		connection.markClosing();
		connection.closeInput();
		const afterGrace = (): Promise<void> =>
			new Promise((resolve) => {
				const timer = setTimeout(resolve, graceMs);
				timer.unref?.();
			});
		await Promise.race([connection.exited, afterGrace()]);
		connection.kill();
		await Promise.race([connection.exited, afterGrace()]);
		void fatal;
	}
}
