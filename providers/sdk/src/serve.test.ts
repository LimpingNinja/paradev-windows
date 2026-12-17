import { describe, expect, it } from "bun:test";
import { PassThrough } from "node:stream";
import { agentMessage, EventQueue, selectOption, sessionEvent } from "./index";
import { serveProvider } from "./serve";
import type { HarnessAdapter } from "./types";

type Frame = {
	jsonrpc: "2.0";
	id?: string | number;
	method?: string;
	params?: unknown;
	result?: unknown;
	error?: { code: number; message: string };
};

class Host {
	readonly input = new PassThrough();
	readonly output = new PassThrough();
	readonly error = new PassThrough();
	readonly events: unknown[] = [];
	private buffered = "";
	private readonly waiters = new Map<
		string | number,
		{ resolve: (v: unknown) => void; reject: (e: Error) => void }
	>();
	constructor() {
		this.output.setEncoding("utf8");
		this.output.on("data", (chunk: string) => {
			this.buffered += chunk;
			let index = this.buffered.indexOf("\n");
			while (index !== -1) {
				const line = this.buffered.slice(0, index);
				this.buffered = this.buffered.slice(index + 1);
				if (line) this.dispatch(JSON.parse(line) as Frame);
				index = this.buffered.indexOf("\n");
			}
		});
	}

	private dispatch(frame: Frame): void {
		if (frame.method === "event") {
			const params = frame.params as { event: unknown };
			this.events.push(params.event);
			return;
		}
		if (frame.method !== undefined) return;
		if (frame.id === undefined) return;
		const waiter = this.waiters.get(frame.id);
		if (!waiter) return;
		this.waiters.delete(frame.id);
		if (frame.error) waiter.reject(new Error(frame.error.message));
		else waiter.resolve(frame.result);
	}

	request(id: number, method: string, params: unknown): Promise<unknown> {
		return new Promise((resolve, reject) => {
			this.waiters.set(id, { resolve, reject });
			this.input.write(
				`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
			);
		});
	}

	notify(method: string, params: unknown): void {
		this.input.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
	}

	async waitForEvent(predicate: (event: never) => boolean): Promise<unknown> {
		for (let attempt = 0; attempt < 200; attempt += 1) {
			const found = this.events.find((event) => predicate(event as never));
			if (found) return found;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		throw new Error("event not received");
	}
}

function fixtureAdapter(): HarnessAdapter {
	const queue = new EventQueue();
	let tone = "balanced";
	return {
		start(options) {
			queue.push(
				sessionEvent({
					status: "idle",
					harnessSessionId: "sdk-native-1",
					configOptions: [
						selectOption({
							id: "tone",
							label: "Tone",
							currentValue: tone,
							options: [
								{ id: "balanced", label: "Balanced" },
								{ id: "concise", label: "Concise" },
							],
						}),
					],
					...(options.modelId ? { modelId: options.modelId } : {}),
				}),
			);
			return queue.iterable();
		},
		prompt(content) {
			const text = content
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join(" ");
			queue.push({
				kind: "turn",
				turn: { id: "turn-1", status: "running", startedAtMs: 1 },
			});
			queue.push(
				agentMessage({
					id: "msg-1",
					turnId: "turn-1",
					text: `${tone}:${text}`,
					startedAtMs: 1,
				}),
			);
			queue.push({
				kind: "turn",
				turn: {
					id: "turn-1",
					status: "completed",
					startedAtMs: 1,
					completedAtMs: 2,
				},
			});
		},
		cancelTurn() {},
		respondToApproval() {},
		async setMode() {
			return true;
		},
		async setConfigOption(configId, value) {
			if (configId !== "tone") return false;
			tone = value;
			queue.push(
				sessionEvent({
					configOptions: [
						selectOption({
							id: "tone",
							label: "Tone",
							currentValue: tone,
							options: [
								{ id: "balanced", label: "Balanced" },
								{ id: "concise", label: "Concise" },
							],
						}),
					],
				}),
			);
			return true;
		},
		async dispose() {
			queue.close();
		},
	};
}

describe("serveProvider selections, models and history", () => {
	it("does not invent selections, passes surface and returns large history", async () => {
		const host = new Host();
		let seenSurface: string | undefined;
		const server = serveProvider(
			{
				createAdapter: () => fixtureAdapter(),
				models: async (_ctx, params) => {
					seenSurface = params?.surface;
					return {
						models: [
							{
								id: "model-a",
								label: "Model A",
								efforts: [
									{
										id: "high",
										label: "High",
										model: params?.surface ?? "chat",
									},
								],
							},
						],
						availability: "reported" as const,
					};
				},
				history: async () =>
					Array.from({ length: 1667 }, (_, index) => ({
						id: `row-${index}`,
						startedAt: "2026-01-01T00:00:00.000Z",
						endedAt: "2026-01-01T00:01:00.000Z",
						model: "model-a",
						providerSessionId: `session-${index}`,
						sessionLabel: `Fixture ${index}`,
						projectId: null,
						cwd: "/tmp/fixture",
						inputTokens: 1,
						cachedInputTokens: 0,
						outputTokens: 2,
						costUsd: 0,
						source: "fixture",
					})),
			},
			{
				input: host.input,
				output: host.output,
				error: host.error,
				exit: () => {},
			},
		);
		await host.request(1, "hello", {
			apiMin: 1,
			apiMax: 1,
			nonce: "n",
			command: "fixture",
			cwd: "/tmp",
			mcpServers: [],
			features: [],
		});
		await host.request(2, "start", {
			options: {
				cwd: "/tmp",
				modelId: "requested-model",
				effortId: "requested-effort",
				modeId: "requested-mode",
				fast: "requested-fast",
			},
		});
		expect(await host.request(3, "startSelections", {})).toEqual({});
		const models = (await host.request(4, "models", {
			surface: "terminal",
		})) as { models: { efforts?: { model?: string }[] }[] };
		expect(seenSurface).toBe("terminal");
		expect(models.models[0]?.efforts?.[0]?.model).toBe("terminal");
		const history = (await host.request(5, "history", {
			days: 30,
		})) as unknown[];
		expect(history).toHaveLength(1667);
		await server.dispose();
	});
});

describe("serveProvider", () => {
	it("passes the requested model surface and preserves sibling model IDs", async () => {
		const host = new Host();
		const worker = serveProvider(
			{
				createAdapter: fixtureAdapter,
				models: async (_context, options) => ({
					models: [
						{
							id: options?.surface ?? "default",
							label: "Model",
							efforts: [
								{ id: "high", label: "High", model: "reported-sibling" },
							],
						},
					],
					availability: "reported",
				}),
			},
			{ input: host.input, output: host.output, exit: () => {} },
		);
		try {
			await host.request(1, "hello", {
				apiMin: 1,
				apiMax: 1,
				nonce: "model-surface",
				command: "fixture",
				cwd: "/fixture",
				env: {},
			});
			expect(await host.request(2, "models", { surface: "terminal" })).toEqual({
				models: [
					{
						id: "terminal",
						label: "Model",
						efforts: [{ id: "high", label: "High", model: "reported-sibling" }],
					},
				],
				availability: "reported",
			});
			expect(await host.request(3, "models", {})).toMatchObject({
				models: [{ id: "default" }],
			});
		} finally {
			await worker.dispose();
		}
	});

	it("negotiates hello and serves chat with a config option change", async () => {
		const host = new Host();
		const worker = serveProvider(
			{ createAdapter: () => fixtureAdapter() },
			{
				input: host.input,
				output: host.output,
				error: host.error,
				exit: () => {},
			},
		);
		const hello = (await host.request(1, "hello", {
			apiMin: 1,
			apiMax: 1,
			nonce: "nonce-1",
			command: "example-agent",
			cwd: "/tmp/work",
			mcpServers: [],
			features: ["event"],
		})) as { api: number; nonce: string; features: string[] };
		expect(hello.api).toBe(1);
		expect(hello.nonce).toBe("nonce-1");
		expect(hello.features).toContain("chat");

		await host.request(2, "start", {
			options: { cwd: "/tmp/work", modelId: "example-1" },
		});
		const started = (await host.waitForEvent(
			(event: { kind: string }) => event.kind === "session",
		)) as { session: { harnessSessionId: string } };
		expect(started.session.harnessSessionId).toBe("sdk-native-1");

		host.notify("prompt", { content: [{ type: "text", text: "hello" }] });
		const message = (await host.waitForEvent(
			(event: { kind: string }) => event.kind === "item",
		)) as { item: { text: string } };
		expect(message.item.text).toBe("balanced:hello");

		const changed = await host.request(3, "setConfigOption", {
			configId: "tone",
			value: "concise",
		});
		expect(changed).toBe(true);

		await host.request(4, "dispose", {});
		await worker.dispose();
	});

	it("rejects an incompatible hello range", async () => {
		const host = new Host();
		serveProvider(
			{ createAdapter: () => fixtureAdapter() },
			{
				input: host.input,
				output: host.output,
				error: host.error,
				exit: () => {},
			},
		);
		await expect(
			host.request(1, "hello", {
				apiMin: 2,
				apiMax: 2,
				nonce: "nonce-2",
				command: "example-agent",
				cwd: "/tmp/work",
				mcpServers: [],
				features: [],
			}),
		).rejects.toThrow("outside the host range");
	});
});
