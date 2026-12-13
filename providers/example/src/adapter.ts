import {
	type AdapterEvent,
	agentMessage,
	type BackgroundTask,
	backgroundTask,
	command,
	EventQueue,
	type HarnessAdapter,
	type HarnessStartOptions,
	type ProviderWorkerContext,
	promptText,
	type SessionConfigOption,
	selectOption,
	sessionEvent,
} from "../../sdk/src/index";

export const EXAMPLE_NATIVE_SESSION_PREFIX = "example-native-";
export const EXAMPLE_TONES = [
	{ id: "concise", label: "Concise" },
	{ id: "balanced", label: "Balanced" },
	{ id: "verbose", label: "Verbose" },
] as const;
export const EXAMPLE_MODES = [
	{ id: "collaborate", label: "Collaborate" },
	{ id: "review", label: "Review" },
] as const;
export const EXAMPLE_COMMANDS = [
	command({
		name: "summarize",
		description: "Summarize the current topic in the selected tone",
		hint: "[topic]",
		category: "native",
	}),
	command({
		name: "outline",
		description: "Outline the current topic as a short plan",
		hint: "[topic]",
		category: "native",
	}),
	command({
		name: "research",
		description: "Start a background research task you can steer or stop",
		hint: "<question>",
		category: "native",
	}),
];

export function depthOptionsForTone(
	tone: string,
): { id: string; label: string }[] {
	if (tone === "concise") return [{ id: "brief", label: "Brief" }];
	if (tone === "verbose") {
		return [
			{ id: "standard", label: "Standard" },
			{ id: "deep", label: "Deep" },
		];
	}
	return [
		{ id: "brief", label: "Brief" },
		{ id: "standard", label: "Standard" },
	];
}

export function exampleConfigOptions(state: {
	tone: string;
	depth: string;
	modelId: string;
}): SessionConfigOption[] {
	return [
		selectOption({
			id: "model",
			label: "Model",
			category: "model",
			currentValue: state.modelId,
			options: [
				{ id: "example-1", label: "Example One" },
				{ id: "example-2", label: "Example Two" },
			],
		}),
		selectOption({
			id: "tone",
			label: "Tone",
			currentValue: state.tone,
			options: EXAMPLE_TONES.map((tone) => ({ ...tone })),
		}),
		selectOption({
			id: "depth",
			label: "Research depth",
			currentValue: state.depth,
			options: depthOptionsForTone(state.tone),
		}),
	];
}

export function createExampleAdapter(
	ctx: ProviderWorkerContext,
): HarnessAdapter {
	const queue = new EventQueue();
	const state = { tone: "balanced", depth: "standard", modelId: "example-1" };
	let modeId = "collaborate";
	let nativeSessionId =
		EXAMPLE_NATIVE_SESSION_PREFIX + globalThis.crypto.randomUUID();
	let startOptions: HarnessStartOptions | null = null;
	let turnCount = 0;
	let messageCount = 0;
	let forkCount = 0;
	let disposed = false;
	const tasks = new Map<string, BackgroundTask>();

	const publishControls = (): void => {
		queue.push(
			sessionEvent({
				modeId,
				modelId: state.modelId,
				configOptions: exampleConfigOptions(state),
				availableCommands: EXAMPLE_COMMANDS,
				backgroundTasks: [...tasks.values()],
				awaitingBackground: [...tasks.values()].some(
					(task) => task.subagentStatus === "running",
				),
			}),
		);
	};

	const reply = (turnId: string, text: string): void => {
		const startedAtMs = Date.now();
		queue.push({
			kind: "turn",
			turn: { id: turnId, status: "running", startedAtMs },
		});
		queue.push(
			agentMessage({
				id: `example-msg-${++messageCount}`,
				turnId,
				text,
				startedAtMs,
				model: state.modelId,
			}),
		);
		queue.push({
			kind: "turn",
			turn: {
				id: turnId,
				status: "completed",
				startedAtMs,
				completedAtMs: startedAtMs + 1,
			},
		});
	};

	const adapter: HarnessAdapter = {
		start(options) {
			startOptions = options;
			state.modelId = options.modelId ?? state.modelId;
			modeId = options.modeId ?? modeId;
			if (options.resume) nativeSessionId = options.resume.harnessSessionId;
			queue.push(
				sessionEvent({
					status: "idle",
					harnessSessionId: nativeSessionId,
					modeId,
					modelId: state.modelId,
					availableModes: EXAMPLE_MODES.map((mode) => ({ ...mode })),
					availableCommands: EXAMPLE_COMMANDS,
					configOptions: exampleConfigOptions(state),
				}),
			);
			return queue.iterable();
		},
		prompt(content) {
			const turnId = `example-turn-${++turnCount}`;
			void (async () => {
				if (disposed) return;
				const notes: string[] = [];
				for (const part of content) {
					if (part.type !== "attachment") continue;
					const resolved = await ctx.resolveAttachment(part);
					notes.push(
						`attachment:${part.name}:${resolved ? resolved.mimeType : "missing"}`,
					);
				}
				const servers = ctx
					.pluginMcpServers()
					.map((server) => server.name)
					.join(",");
				if (servers) notes.push(`mcp:${servers}`);
				const text = promptText(content).trim();
				const suffix = notes.length ? ` | ${notes.join(" | ")}` : "";
				if (text.startsWith("research:") || text.startsWith("/research")) {
					const question = text.replace(/^\/?research:?\s*/, "");
					const task = backgroundTask({
						id: `research-${turnCount}`,
						name: `Research: ${question || "topic"}`,
						detail: question,
						canStop: true,
						canSteer: true,
						canBackground: true,
						startedAtMs: Date.now(),
					});
					tasks.set(task.id, task);
					publishControls();
					reply(turnId, `Research started (${task.id}): ${question}${suffix}`);
					return;
				}
				if (text.startsWith("/summarize")) {
					const topic =
						text.replace(/^\/summarize\s*/, "") || "the conversation";
					reply(
						turnId,
						`[${state.tone}/${state.depth}] Summary of ${topic}: key points only.${suffix}`,
					);
					return;
				}
				if (text.startsWith("/outline")) {
					const topic = text.replace(/^\/outline\s*/, "") || "the conversation";
					reply(
						turnId,
						`[${state.tone}/${state.depth}] Outline of ${topic}: 1. Context 2. Options 3. Next step.${suffix}`,
					);
					return;
				}
				reply(
					turnId,
					`[${state.tone}/${state.depth}] ${text} (via ${ctx.command})${suffix}`,
				);
			})();
		},
		cancelTurn() {},
		async steer(content) {
			return promptText(content).includes("accept-steer");
		},
		respondToApproval() {},
		async setMode(nextModeId) {
			if (!EXAMPLE_MODES.some((mode) => mode.id === nextModeId)) return false;
			modeId = nextModeId;
			publishControls();
			return true;
		},
		async startSelections() {
			return {
				modeId,
				modelId: state.modelId,
				...(startOptions?.effortId ? { effortId: startOptions.effortId } : {}),
			};
		},
		async setConfigOption(configId, value) {
			if (configId === "tone") {
				if (!EXAMPLE_TONES.some((tone) => tone.id === value)) return false;
				state.tone = value;
				const allowed = depthOptionsForTone(value);
				if (!allowed.some((option) => option.id === state.depth)) {
					state.depth = allowed[0]?.id ?? "standard";
				}
				publishControls();
				return true;
			}
			if (configId === "depth") {
				if (
					!depthOptionsForTone(state.tone).some((option) => option.id === value)
				) {
					return false;
				}
				state.depth = value;
				publishControls();
				return true;
			}
			if (configId === "model") {
				if (value !== "example-1" && value !== "example-2") return false;
				state.modelId = value;
				publishControls();
				return true;
			}
			return false;
		},
		async fork() {
			forkCount += 1;
			return `${nativeSessionId}-fork-${forkCount}`;
		},
		async stopBackgroundTask(taskId) {
			const task = tasks.get(taskId);
			if (!task) return false;
			tasks.set(taskId, { ...task, subagentStatus: "stopped", canStop: false });
			publishControls();
			return true;
		},
		async steerSubagent(taskId, content) {
			const task = tasks.get(taskId);
			if (!task || task.subagentStatus !== "running") return false;
			tasks.set(taskId, {
				...task,
				detail: `${task.detail ?? ""} ${promptText(content)}`.trim(),
			});
			publishControls();
			return true;
		},
		async backgroundSubagent(taskId) {
			return tasks.has(taskId);
		},
		async discoverModels() {
			return exampleConfigOptions(state);
		},
		async discoverSessions(input) {
			return {
				supported: true,
				sessions: [
					{
						sessionId: nativeSessionId,
						cwd: input.cwd,
						title: "Example session",
					},
				],
			};
		},
		async dispose() {
			disposed = true;
			queue.close();
		},
	};
	return adapter;
}

export type { AdapterEvent };
