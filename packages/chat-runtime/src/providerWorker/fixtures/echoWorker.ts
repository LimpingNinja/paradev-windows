import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import type {
	AdapterEvent,
	HarnessAdapter,
	HarnessStartOptions,
	ProviderWorkerContext,
} from "../author";
import { serveProvider } from "../author";

function spawnSleeperChild(pidFile: string): void {
	const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
		stdio: "ignore",
		windowsHide: true,
		detached: process.platform === "win32",
	});
	child.on("error", () => undefined);
	child.unref();
	writeFileSync(pidFile, String(child.pid ?? ""));
}

class FixtureQueue {
	private readonly buffered: AdapterEvent[] = [];
	private waiter: (() => void) | null = null;
	private closed = false;

	push(event: AdapterEvent): void {
		if (this.closed) return;
		this.buffered.push(event);
		const waiter = this.waiter;
		this.waiter = null;
		waiter?.();
	}

	close(): void {
		this.closed = true;
		const waiter = this.waiter;
		this.waiter = null;
		waiter?.();
	}

	async *iterate(): AsyncGenerator<AdapterEvent> {
		for (;;) {
			const next = this.buffered.shift();
			if (next) {
				yield next;
				continue;
			}
			if (this.closed) return;
			await new Promise<void>((resolve) => {
				this.waiter = resolve;
			});
		}
	}
}

function createFixtureAdapter(ctx: ProviderWorkerContext): HarnessAdapter {
	const queue = new FixtureQueue();
	let turnCount = 0;
	let messageCount = 0;
	let startOptions: HarnessStartOptions | null = null;
	let releaseHang: (() => void) | null = null;
	let disposed = false;

	const adapter: HarnessAdapter = {
		start(options) {
			startOptions = options;
			queue.push({
				kind: "session",
				session: {
					status: "idle",
					harnessSessionId:
						options.resume?.harnessSessionId ?? "fixture-native-1",
					...(options.modeId ? { modeId: options.modeId } : {}),
					...(options.modelId ? { modelId: options.modelId } : {}),
				},
			});
			return queue.iterate();
		},
		prompt(content) {
			const turnId = `turn-${++turnCount}`;
			const startedAtMs = turnCount;
			queue.push({
				kind: "turn",
				turn: { id: turnId, status: "running", startedAtMs },
			});
			const text = content
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join(" ");
			void (async () => {
				const pidFile = ctx.env.FIXTURE_CHILD_FILE;
				if (text === "spawn-child-die" && pidFile) {
					spawnSleeperChild(pidFile);
					await new Promise<void>((resolve) => setImmediate(resolve));
					process.exit(3);
				}
				if (text === "spawn-child" && pidFile) {
					spawnSleeperChild(pidFile);
				}
				if (text === "die") {
					await new Promise<void>((resolve) => setImmediate(resolve));
					process.exit(3);
				}
				if (text === "hang" || ctx.env.FIXTURE_MODE === "hang") {
					await new Promise<void>((resolve) => {
						releaseHang = resolve;
					});
					if (disposed) return;
					queue.push({
						kind: "turn",
						turn: {
							id: turnId,
							status: "interrupted",
							startedAtMs,
							completedAtMs: startedAtMs + 1,
						},
					});
					return;
				}
				const attachmentNotes: string[] = [];
				for (const part of content) {
					if (part.type !== "attachment") continue;
					const resolved = await ctx.resolveAttachment(part);
					attachmentNotes.push(
						`attachment:${part.name}:${resolved ? resolved.mimeType : "missing"}:${resolved ? resolved.data.length : 0}`,
					);
				}
				const servers = ctx
					.pluginMcpServers()
					.map((server) => server.name)
					.join(",");
				const reply = [
					text.toUpperCase(),
					...attachmentNotes,
					...(servers ? [`mcp:${servers}`] : []),
					`cli:${ctx.command}`,
					`runas:${"ELECTRON_RUN_AS_NODE" in ctx.env ? "present" : "absent"}`,
				].join("|");
				queue.push({
					kind: "item",
					turnId,
					item: {
						id: `msg-${++messageCount}`,
						kind: "agent_message",
						startedAtMs,
						text: reply,
					},
				});
				queue.push({
					kind: "turn",
					turn: {
						id: turnId,
						status: "completed",
						startedAtMs,
						completedAtMs: startedAtMs + 1,
					},
				});
			})();
		},
		cancelTurn() {
			releaseHang?.();
			releaseHang = null;
		},
		async steer(content) {
			const text = content
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join(" ");
			return text.includes("accept-steer");
		},
		respondToApproval() {},
		async setMode(modeId) {
			if (modeId === "refuse") return false;
			queue.push({ kind: "session", session: { modeId } });
			return true;
		},
		async startSelections() {
			return {
				...(startOptions?.modeId ? { modeId: startOptions.modeId } : {}),
				...(startOptions?.modelId ? { modelId: startOptions.modelId } : {}),
				...(startOptions?.effortId ? { effortId: startOptions.effortId } : {}),
			};
		},
		async discoverModels() {
			return [
				{
					id: "fixture-models",
					label: "Fixture models",
					currentValue: "fixture-1",
					options: [{ id: "fixture-1", label: "Fixture One" }],
				},
			];
		},
		async discoverSessions(input) {
			return {
				supported: true,
				sessions: [
					{ sessionId: "fixture-native-1", cwd: input.cwd, title: "Fixture" },
				],
			};
		},
		async dispose() {
			disposed = true;
			releaseHang?.();
			releaseHang = null;
			queue.close();
		},
	};
	if (ctx.env.FIXTURE_NO_SELECTIONS === "1") delete adapter.startSelections;
	return adapter;
}

serveProvider({
	createAdapter: createFixtureAdapter,
	models: async (_ctx, params) => ({
		models: [
			{
				id: "fixture-1",
				label: "Fixture One",
				efforts: [
					{ id: "high", label: "High", model: params?.surface ?? "chat" },
				],
			},
		],
		defaultModel: "fixture-1",
		availability: "reported",
	}),
	quota: async () => [{ provider: "fixture", used: 3, limit: 10 }],
	history: async (_ctx, params) => [
		{
			id: "history-1",
			days: params.days ?? null,
			cutoffMs: params.cutoffMs ?? null,
		},
	],
});
