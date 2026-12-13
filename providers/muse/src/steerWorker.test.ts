import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { serveProvider } from "../../../packages/chat-runtime/src/providerWorker";
import { MuseAdapter } from "./museAdapter";

/**
 * Regression: a steer whose MSP acknowledgement is lost must cross the
 * provider-worker boundary as an error, never as a `false` decline that a
 * caller could resend as a normal prompt. The host proxy maps only
 * RPC_METHOD_NOT_FOUND (-32601) to false and rethrows anything else.
 */
test("a lost steer acknowledgement propagates as an uncertain worker error", async () => {
	const adapter = new MuseAdapter({
		fallbackModels: [{ id: "bundled", label: "Bundled" }],
		steerTimeoutMs: 30,
		createTransport(h) {
			return {
				async close() {},
				send(line) {
					const { id, method, params } = JSON.parse(line);
					if (id === undefined || method === "turn/steer") return;
					const session = {
						sessionId: "s",
						workspaceRoot: "/work",
						modelId: "wonder",
						approvalMode: { mode: "onRequest" },
					};
					let result: unknown = {};
					switch (method) {
						case "initialize":
							result = { schema: { version: 1 }, grantedCapabilities: [] };
							break;
						case "session/start":
						case "session/read":
							result = { session };
							break;
						case "model/list":
							result = {
								models: [
									{
										modelId: "wonder",
										displayLabel: "Wonder",
										isDefault: true,
										variants: [],
									},
								],
							};
							break;
						case "skill/list":
							result = { skills: [] };
							break;
						case "turn/start":
							result = { turnId: params.commandId };
							break;
					}
					h.onLine(JSON.stringify({ id, result }));
				},
			};
		},
	});

	const input = new PassThrough();
	const output = new PassThrough();
	const frames: Record<string, unknown>[] = [];
	let buffered = "";
	output.on("data", (chunk: Buffer) => {
		buffered += chunk.toString();
		for (
			let end = buffered.indexOf("\n");
			end !== -1;
			end = buffered.indexOf("\n")
		) {
			frames.push(JSON.parse(buffered.slice(0, end)));
			buffered = buffered.slice(end + 1);
		}
	});
	const worker = serveProvider(
		{ createAdapter: () => adapter },
		{ input, output, error: new PassThrough(), exit: () => {} },
	);
	let nextId = 1;
	const call = async (method: string, params: unknown) => {
		const id = nextId++;
		input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		const deadline = Date.now() + 4000;
		while (Date.now() < deadline) {
			const frame = frames.find((f) => f.id === id);
			if (frame) return frame;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		throw new Error(`no worker response for ${method}`);
	};

	try {
		const hello = await call("hello", {
			apiMin: 1,
			apiMax: 1,
			nonce: "steer-regression",
			command: "muse",
			cwd: "/work",
			mcpServers: [],
			features: [],
		});
		expect(hello.error).toBeUndefined();
		const started = await call("start", { options: { cwd: "/work" } });
		expect(started.error).toBeUndefined();
		await call("prompt", { content: [{ type: "text", text: "Hello" }] });
		const deadline = Date.now() + 4000;
		while (!adapter.canSteer() && Date.now() < deadline)
			await new Promise((resolve) => setTimeout(resolve, 5));
		expect(adapter.canSteer()).toBe(true);

		const steered = await call("steer", {
			content: [{ type: "text", text: "Update" }],
		});
		expect(steered.result).toBeUndefined();
		const error = steered.error as { code: number; message: string };
		expect(error.code).not.toBe(-32601);
		expect(error.message.toLowerCase()).toContain("uncertain");
		expect(error.message).toContain("must not be resent");
	} finally {
		await worker.dispose().catch(() => undefined);
		await adapter.dispose().catch(() => undefined);
		input.end();
	}
});
