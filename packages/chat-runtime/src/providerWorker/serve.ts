import type {
	ChatMcpServer,
	HarnessAdapter,
	ResolveAttachment,
} from "../harness/types";
import {
	type BoundedJsonOptions,
	DEFAULT_PROVIDER_WORKER_LIMITS,
	encodeFrame,
	errorMessage,
	type HelloParams,
	historyFrameOptions,
	isRecord,
	LineSplitter,
	PROVIDER_WORKER_API,
	ProviderWorkerError,
	type ProviderWorkerLimits,
	parseFrameLine,
	RPC_INCOMPATIBLE_API,
	RPC_INTERNAL_ERROR,
	RPC_INVALID_PARAMS,
	RPC_METHOD_NOT_FOUND,
	RPC_NOT_STARTED,
	RPC_OVERLOADED,
	type RpcId,
	rpcCodeOf,
	validateAdapterEvent,
	validateAttachmentPart,
	validateBoundedJson,
	validateDecision,
	validateHelloParams,
	validateHistoryResult,
	validateMcpServers,
	validateResolvedAttachment,
	validateStartOptions,
	validateUserContent,
	type WorkerFrame,
	WorkerMethod,
} from "./protocol";

export type ProviderWorkerContext = {
	command: string;
	env: NodeJS.ProcessEnv;
	cwd: string;
	resolveAttachment: ResolveAttachment;
	pluginMcpServers: () => ChatMcpServer[];
};

export type HistoryParams = { days?: number; cutoffMs?: number };

export type ModelsParams = { surface?: "chat" | "terminal" };

export type ProviderWorkerModel = {
	id: string;
	label: string;
	description?: string;
	efforts?: { id: string; label: string; model?: string }[];
	facets?: { role: string; value: string }[];
	supportsImages?: boolean;
};

export type ProviderWorkerCatalog = {
	models: ProviderWorkerModel[];
	defaultModel?: string;
	defaultEffort?: string;
	availability: "reported" | "unknown";
};

export type ServeProviderHandlers<Quota = unknown, History = unknown> = {
	createAdapter: (ctx: ProviderWorkerContext) => HarnessAdapter;
	models?: (
		ctx: ProviderWorkerContext,
		params?: ModelsParams,
	) => Promise<ProviderWorkerCatalog>;
	quota?: (ctx: ProviderWorkerContext) => Promise<Quota[]>;
	history?: (
		ctx: ProviderWorkerContext,
		params: HistoryParams,
	) => Promise<History[]>;
};

export type ServeInput = {
	setEncoding: (encoding: "utf8") => unknown;
	on: {
		(event: "data", listener: (chunk: string) => void): unknown;
		(event: "end", listener: () => void): unknown;
		(event: "error", listener: (error: Error) => void): unknown;
	};
};

export type ServeOutput = {
	write: (chunk: string, callback?: () => void) => unknown;
	on: (event: "error", listener: (error: Error) => void) => unknown;
	writableLength?: number;
};

export type ServeProviderIo = {
	input: ServeInput;
	output: ServeOutput;
	error?: Pick<ServeOutput, "write">;
	exit?: (code: number) => void;
	limits?: Partial<ProviderWorkerLimits>;
};

type PendingReverse = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

export function serveProvider<Quota = unknown, History = unknown>(
	handlers: ServeProviderHandlers<Quota, History>,
	io?: ServeProviderIo,
): { dispose: () => Promise<void> } {
	const input: ServeInput = io?.input ?? process.stdin;
	const output: ServeOutput = io?.output ?? process.stdout;
	const errorOut: Pick<ServeOutput, "write"> = io?.error ?? process.stderr;
	const realProcess = io === undefined;
	const limits: ProviderWorkerLimits = {
		...DEFAULT_PROVIDER_WORKER_LIMITS,
		...(io?.limits ?? {}),
	};
	const splitter = new LineSplitter(limits);
	const pending = new Map<RpcId, PendingReverse>();
	let nextReverseId = 1;
	let hello: HelloParams | null = null;
	let mcpServers: ChatMcpServer[] = [];
	let adapter: HarnessAdapter | null = null;
	let started = false;
	let disposed = false;
	let pumpDone: Promise<void> | null = null;

	const logError = (message: string): void => {
		try {
			errorOut.write(`${message.slice(0, 4096)}\n`);
		} catch {}
	};

	const writeFrame = (frame: WorkerFrame): void => {
		const line = encodeFrame(frame, limits);
		if (
			(output.writableLength ?? 0) + Buffer.byteLength(line) >
			2 * limits.maxFrameBytes
		) {
			throw new ProviderWorkerError(
				RPC_OVERLOADED,
				"Provider output stream is overloaded.",
			);
		}
		output.write(`${line}\n`);
	};

	const respond = (
		id: RpcId,
		result: unknown,
		bounds?: BoundedJsonOptions,
	): void => {
		validateBoundedJson(result, "result", bounds);
		writeFrame({ jsonrpc: "2.0", id, result });
	};

	const respondError = (id: RpcId, error: unknown): void => {
		writeFrame({
			jsonrpc: "2.0",
			id,
			error: { code: rpcCodeOf(error), message: errorMessage(error) },
		});
	};

	const reverseRequest = (
		method: string,
		params: unknown,
	): Promise<unknown> => {
		if (disposed) {
			return Promise.reject(new Error("provider worker is disposed"));
		}
		if (pending.size >= limits.maxPendingRequests) {
			return Promise.reject(new Error("too many pending host requests"));
		}
		const id = `w:${nextReverseId++}`;
		return new Promise((resolve, reject) => {
			pending.set(id, { resolve, reject });
			try {
				writeFrame({ jsonrpc: "2.0", id, method, params });
			} catch (error) {
				pending.delete(id);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	};

	const ctx: ProviderWorkerContext = {
		get command() {
			return hello?.command ?? "";
		},
		env: Object.fromEntries(
			Object.entries(process.env).filter(
				([name]) => name.toUpperCase() !== "ELECTRON_RUN_AS_NODE",
			),
		),
		get cwd() {
			return hello?.cwd ?? process.cwd();
		},
		resolveAttachment: async (part) => {
			const result = await reverseRequest(WorkerMethod.resolveAttachment, {
				part: validateAttachmentPart(part),
			});
			return validateResolvedAttachment(result, limits);
		},
		pluginMcpServers: () => mcpServers,
	};

	const getAdapter = (): HarnessAdapter => {
		if (!hello) {
			throw new ProviderWorkerError(RPC_NOT_STARTED, "hello has not completed");
		}
		adapter ??= handlers.createAdapter(ctx);
		return adapter;
	};

	const requireStarted = (): HarnessAdapter => {
		if (!started || !adapter) {
			throw new ProviderWorkerError(RPC_NOT_STARTED, "session has not started");
		}
		return adapter;
	};

	const exitProcess = (code: number): void => {
		if (io?.exit) {
			io.exit(code);
			return;
		}
		if (realProcess) {
			output.write("", () => process.exit(code));
		}
	};

	const disposeAdapter = async (): Promise<void> => {
		if (disposed) return;
		disposed = true;
		for (const [id, entry] of [...pending]) {
			pending.delete(id);
			entry.reject(new Error("provider worker is disposed"));
		}
		try {
			await adapter?.dispose();
		} finally {
			await pumpDone?.catch(() => undefined);
		}
	};

	const startPump = (iterable: AsyncIterable<unknown>): void => {
		pumpDone = (async () => {
			try {
				for await (const raw of iterable as AsyncIterable<unknown>) {
					if (disposed) return;
					const event = validateAdapterEvent(raw);
					writeFrame({
						jsonrpc: "2.0",
						method: WorkerMethod.event,
						params: { event },
					});
				}
				if (!disposed) {
					writeFrame({
						jsonrpc: "2.0",
						method: WorkerMethod.ended,
						params: {},
					});
				}
			} catch (error) {
				if (
					error instanceof ProviderWorkerError &&
					error.rpcCode === RPC_OVERLOADED
				) {
					logError("provider worker output is overloaded");
					void disposeAdapter().then(() => exitProcess(1));
					return;
				}
				if (!disposed) {
					try {
						writeFrame({
							jsonrpc: "2.0",
							method: WorkerMethod.fatal,
							params: { message: errorMessage(error) },
						});
					} catch {
						logError(`provider worker pump failed: ${errorMessage(error)}`);
					}
				}
			}
		})();
	};

	const handleRequest = async (
		method: string,
		params: unknown,
	): Promise<unknown> => {
		if (method === WorkerMethod.hello) {
			const parsed = validateHelloParams(params);
			if (
				PROVIDER_WORKER_API < parsed.apiMin ||
				PROVIDER_WORKER_API > parsed.apiMax
			) {
				throw new ProviderWorkerError(
					RPC_INCOMPATIBLE_API,
					`provider worker api ${PROVIDER_WORKER_API} is outside the host range`,
				);
			}
			hello = parsed;
			mcpServers = parsed.mcpServers;
			const features = ["chat", "event", "resolveAttachment"];
			if (handlers.models) features.push("models");
			if (handlers.quota) features.push("quota");
			if (handlers.history) features.push("history");
			return { api: PROVIDER_WORKER_API, nonce: parsed.nonce, features };
		}
		if (!hello) {
			throw new ProviderWorkerError(RPC_NOT_STARTED, "hello has not completed");
		}
		switch (method) {
			case WorkerMethod.start: {
				if (started) {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"session has already started",
					);
				}
				if (!isRecord(params)) {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"start params must be an object",
					);
				}
				if (params.mcpServers !== undefined) {
					mcpServers = validateMcpServers(params.mcpServers);
				}
				const startOptions = validateStartOptions(params.options);
				const created = getAdapter();
				const iterable = created.start(startOptions);
				started = true;
				startPump(iterable as AsyncIterable<unknown>);
				return { started: true };
			}
			case WorkerMethod.prompt: {
				const target = requireStarted();
				if (!isRecord(params)) {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"prompt params must be an object",
					);
				}
				target.prompt(validateUserContent(params.content));
				return { accepted: true };
			}
			case WorkerMethod.cancelTurn: {
				requireStarted().cancelTurn();
				return { canceled: true };
			}
			case WorkerMethod.steer: {
				const target = requireStarted();
				if (!isRecord(params)) {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"steer params must be an object",
					);
				}
				const content = validateUserContent(params.content);
				return target.steer ? await target.steer(content) : false;
			}
			case WorkerMethod.respondToApproval: {
				const target = requireStarted();
				if (!isRecord(params) || typeof params.approvalId !== "string") {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"approval params are invalid",
					);
				}
				target.respondToApproval(
					params.approvalId,
					validateDecision(params.decision),
				);
				return { answered: true };
			}
			case WorkerMethod.setMode: {
				const target = requireStarted();
				if (!isRecord(params) || typeof params.modeId !== "string") {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"mode params are invalid",
					);
				}
				return await target.setMode(params.modeId);
			}
			case WorkerMethod.startSelections: {
				const target = getAdapter();
				return target.startSelections ? await target.startSelections() : {};
			}
			case WorkerMethod.setConfigOption: {
				const target = requireStarted();
				if (
					!isRecord(params) ||
					typeof params.configId !== "string" ||
					typeof params.value !== "string"
				) {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"config option params are invalid",
					);
				}
				return target.setConfigOption
					? await target.setConfigOption(params.configId, params.value)
					: false;
			}
			case WorkerMethod.fork: {
				const target = requireStarted();
				if (!target.fork) return null;
				const cut =
					isRecord(params) && isRecord(params.cut)
						? { upToMessageId: String(params.cut.upToMessageId ?? "") }
						: undefined;
				return await target.fork(cut);
			}
			case WorkerMethod.stopBackgroundTask: {
				const target = requireStarted();
				if (!isRecord(params) || typeof params.taskId !== "string") {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"task params are invalid",
					);
				}
				return target.stopBackgroundTask
					? await target.stopBackgroundTask(params.taskId)
					: false;
			}
			case WorkerMethod.steerSubagent: {
				const target = requireStarted();
				if (!isRecord(params) || typeof params.taskId !== "string") {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"subagent params are invalid",
					);
				}
				return target.steerSubagent
					? await target.steerSubagent(
							params.taskId,
							validateUserContent(params.content),
						)
					: false;
			}
			case WorkerMethod.backgroundSubagent: {
				const target = requireStarted();
				if (!isRecord(params) || typeof params.taskId !== "string") {
					throw new ProviderWorkerError(
						RPC_INVALID_PARAMS,
						"subagent params are invalid",
					);
				}
				return target.backgroundSubagent
					? await target.backgroundSubagent(params.taskId)
					: false;
			}
			case WorkerMethod.discoverModels: {
				const target = getAdapter();
				const cwd =
					isRecord(params) && typeof params.cwd === "string"
						? params.cwd
						: ctx.cwd;
				return target.discoverModels ? await target.discoverModels(cwd) : [];
			}
			case WorkerMethod.discoverSessions: {
				const target = getAdapter();
				if (!target.discoverSessions) return { supported: false, sessions: [] };
				const cwd =
					isRecord(params) && typeof params.cwd === "string"
						? params.cwd
						: ctx.cwd;
				const cursor =
					isRecord(params) && typeof params.cursor === "string"
						? params.cursor
						: undefined;
				return await target.discoverSessions({
					cwd,
					...(cursor ? { cursor } : {}),
				});
			}
			case WorkerMethod.models: {
				if (!handlers.models) {
					throw new ProviderWorkerError(
						RPC_METHOD_NOT_FOUND,
						"models is not supported by this provider",
					);
				}
				const surface = isRecord(params) ? params.surface : undefined;
				return await handlers.models(
					ctx,
					surface === "chat" || surface === "terminal"
						? { surface }
						: undefined,
				);
			}
			case WorkerMethod.quota: {
				if (!handlers.quota) {
					throw new ProviderWorkerError(
						RPC_METHOD_NOT_FOUND,
						"quota is not supported by this provider",
					);
				}
				return await handlers.quota(ctx);
			}
			case WorkerMethod.history: {
				if (!handlers.history) {
					throw new ProviderWorkerError(
						RPC_METHOD_NOT_FOUND,
						"history is not supported by this provider",
					);
				}
				const historyParams: HistoryParams = isRecord(params)
					? {
							...(typeof params.days === "number" ? { days: params.days } : {}),
							...(typeof params.cutoffMs === "number"
								? { cutoffMs: params.cutoffMs }
								: {}),
						}
					: {};
				return validateHistoryResult(
					await handlers.history(ctx, historyParams),
					limits,
				);
			}
			case WorkerMethod.dispose: {
				await disposeAdapter();
				return { disposed: true };
			}
			default:
				throw new ProviderWorkerError(
					RPC_METHOD_NOT_FOUND,
					`unknown method ${method}`,
				);
		}
	};

	const handleFrame = (frame: WorkerFrame): void => {
		if (frame.method !== undefined) {
			const job = handleRequest(frame.method, frame.params);
			if (frame.id === undefined) {
				job.catch((error: unknown) =>
					logError(
						`provider worker ${frame.method} failed: ${errorMessage(error)}`,
					),
				);
				return;
			}
			const id = frame.id;
			const wasDispose = frame.method === WorkerMethod.dispose;
			job.then(
				(result) => {
					try {
						respond(
							id,
							result ?? null,
							frame.method === WorkerMethod.history
								? historyFrameOptions(limits)
								: undefined,
						);
					} catch (error) {
						respondError(id, error);
						return;
					}
					if (wasDispose) exitProcess(0);
				},
				(error: unknown) => respondError(id, error),
			);
			return;
		}
		if (frame.id !== undefined) {
			const entry = pending.get(frame.id);
			if (!entry) return;
			pending.delete(frame.id);
			if (frame.error) {
				entry.reject(
					new ProviderWorkerError(frame.error.code, frame.error.message),
				);
			} else {
				entry.resolve(frame.result);
			}
		}
	};

	const onData = (chunk: string): void => {
		let lines: string[];
		try {
			lines = splitter.push(chunk);
		} catch (error) {
			logError(`provider worker frame fault: ${errorMessage(error)}`);
			void disposeAdapter().then(() => exitProcess(1));
			return;
		}
		for (const line of lines) {
			try {
				handleFrame(parseFrameLine(line, limits));
			} catch (error) {
				logError(`provider worker frame fault: ${errorMessage(error)}`);
				void disposeAdapter().then(() => exitProcess(1));
				return;
			}
		}
	};

	output.on("error", () => {
		void disposeAdapter().then(() => exitProcess(1));
	});
	input.setEncoding("utf8");
	input.on("data", onData);
	input.on("end", () => {
		void disposeAdapter().then(() => {
			if (!disposed) return;
			exitProcess(0);
		});
	});
	input.on("error", (error: Error) => {
		logError(`provider worker input failed: ${error.message}`);
		void disposeAdapter().then(() => exitProcess(1));
	});

	return {
		dispose: async () => {
			await disposeAdapter();
		},
	};
}

export function unhandledServeError(error: unknown): ProviderWorkerError {
	return new ProviderWorkerError(RPC_INTERNAL_ERROR, errorMessage(error));
}
