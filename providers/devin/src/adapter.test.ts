import { describe, expect, test } from "bun:test";
import type { AcpTransportHandlers } from "../../../packages/chat-runtime/src/harness/acp";
import type {
	AdapterEvent,
	HarnessStartOptions,
	ResolveAttachment,
} from "../../../packages/chat-runtime/src/harness/types";
import { createDevinAdapter } from "./adapter";

const pair = "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium";
const other = "fusion-claude-opus-5-5-medium-sidekick-swe-2-medium";
const model = {
	id: "model",
	name: "Model",
	category: "model",
	options: [
		{ value: "plain", name: "Plain" },
		{
			name: "Pairs",
			options: [
				{
					value: pair,
					name: "Fusion (Claude Opus 5.5 Medium\n + SWE-2.1 Medium)",
					_meta: { "cognition.ai/supportsImages": false },
				},
				{
					value: other,
					name: "Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)",
				},
			],
		},
	],
};
const effort = {
	id: "effort",
	name: "Effort",
	category: "thought_level",
	options: [
		{ value: "medium", name: "Medium" },
		{ value: "high", name: "High" },
	],
};

function config(modelId = "plain", effortId = "medium") {
	return {
		configOptions: [
			{ ...model, currentValue: modelId },
			{ ...effort, currentValue: effortId },
		],
	};
}

const wanted = { modelId: pair, effortId: "high" };
const draft = [{ type: "text" as const, text: "unsent draft" }];

function session(
	initial: object,
	replies: (object | ((reply: (response: object) => void) => void))[],
	picks: Omit<HarnessStartOptions, "cwd"> = wanted,
	resolveAttachment: ResolveAttachment = async () => null,
) {
	let transport!: AcpTransportHandlers;
	const writes: string[] = [];
	const prompts: unknown[] = [];
	const events: AdapterEvent[] = [];
	const adapter = createDevinAdapter(
		{
			command: "fake",
			cwd: "/work",
			env: {},
			pluginMcpServers: () => [],
			resolveAttachment,
		},
		{
			requestTimeoutMs: 20,
			createTransport: (_, handlers) => {
				transport = handlers;
				return {
					close: async () => {},
					send: (line) => {
						const { id, method, params } = JSON.parse(line);
						const reply = (result: unknown) =>
							handlers.onLine(JSON.stringify({ jsonrpc: "2.0", id, result }));
						if (method === "initialize")
							reply({ protocolVersion: 1, capabilities: {} });
						if (method === "session/new") reply({ sessionId: "s", ...initial });
						if (
							method === "session/set_config_option" ||
							method === "session/set_mode"
						) {
							writes.push(params.value ?? params.modeId);
							const result = replies.shift();
							if (result instanceof Error)
								handlers.onLine(
									JSON.stringify({
										jsonrpc: "2.0",
										id,
										error: { code: -32602, message: result.message },
									}),
								);
							else if (typeof result === "function") result(reply);
							else reply(result ?? {});
						}
						if (method === "session/prompt") {
							prompts.push(params.prompt);
							reply({ stopReason: "end_turn" });
						}
					},
				};
			},
		},
	);
	const stream = adapter
		.start({ cwd: "/work", ...picks })
		[Symbol.asyncIterator]();
	async function turn() {
		let running: string | undefined;
		while (true) {
			const next = await stream.next();
			if (next.done) throw new Error("Stream closed before the turn ended");
			const event = next.value;
			events.push(event);
			if (event.kind === "turn") {
				if (event.turn.status === "running") running = event.turn.id;
				else if (event.turn.id === running) return event.turn;
			}
		}
	}
	function notify(update: object) {
		transport.onLine(
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: { sessionId: "s", update },
			}),
		);
	}
	function options() {
		return events
			.flatMap((e) =>
				e.kind === "session" && e.session.configOptions
					? [e.session.configOptions]
					: [],
			)
			.at(-1);
	}
	return { adapter, writes, prompts, turn, notify, options };
}

describe("Devin selection confirmation", () => {
	test.each([
		["retained another model", [config(other)], [pair]],
		["omitted the model response", [{}], [pair]],
		[
			"omitted the current model",
			[{ configOptions: [model, { ...effort, currentValue: "medium" }] }],
			[pair],
		],
		[
			"removed effort",
			[{ configOptions: [{ ...model, currentValue: pair }] }],
			[pair],
		],
		[
			"stopped offering High",
			[
				{
					configOptions: [
						{ ...model, currentValue: pair },
						{
							...effort,
							currentValue: "medium",
							options: effort.options.slice(0, 1),
						},
					],
				},
			],
			[pair],
		],
		["retained Medium", [config(pair), config(pair)], [pair, "high"]],
		[
			"rejected High",
			[config(pair), new Error("High not available")],
			[pair, "high"],
		],
		[
			"omitted the current effort",
			[
				config(pair),
				{ configOptions: [{ ...model, currentValue: pair }, effort] },
			],
			[pair, "high"],
		],
		[
			"switched pairs on High",
			[config(pair), config(other, "high")],
			[pair, "high"],
		],
		["omitted the effort response", [config(pair), {}], [pair, "high"]],
	] as const)("holds a draft when the provider %s", async (_, responses, expectedWrites) => {
		const s = session(config(), [...responses]);
		s.adapter.prompt(draft);
		expect(await s.turn()).toMatchObject({
			status: "failed",
			error: { kind: "model_unavailable" },
		});
		expect(s.writes).toEqual([...expectedWrites]);
		expect(s.prompts).toHaveLength(0);
		expect(await s.adapter.startSelections?.()).not.toHaveProperty("effortId");
		await s.adapter.dispose();
	});

	test("uses only the refreshed effort choices and exposes facets on the live grouped rows", async () => {
		const s = session(
			{ configOptions: [{ ...model, currentValue: "plain" }] },
			[config(pair), config(pair, "high")],
		);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("completed");
		expect(await s.adapter.startSelections?.()).toEqual(wanted);
		expect(s.writes).toEqual([pair, "high"]);
		expect(s.prompts).toEqual([draft]);
		const choices = s.options()?.[0]?.options;
		expect(choices?.[0]).not.toHaveProperty("facets");
		expect(choices?.[1]).toMatchObject({
			id: pair,
			supportsImages: false,
			facets: [
				{ role: "lead", value: "Claude Opus 5.5 Medium" },
				{ role: "sidekick", value: "SWE-2.1 Medium" },
			],
		});
		expect(choices?.[2]?.facets).toContainEqual({
			role: "sidekick",
			value: "SWE-2 Medium",
		});
		await s.adapter.dispose();
	});

	test("holds a live edit on a default pair until the delayed response, then requires explicit recovery", async () => {
		let answer!: (response: object) => void;
		let ready!: () => void;
		const pending = new Promise<void>((resolve) => {
			ready = resolve;
		});
		const s = session(
			config(pair),
			[
				(reply: typeof answer) => {
					answer = reply;
					ready();
				},
				config(pair, "high"),
			],
			{},
		);
		await s.adapter.startSelections?.();
		const edit = s.adapter.setConfigOption?.("effort", "high");
		s.adapter.prompt(draft);
		await pending;
		expect(s.prompts).toHaveLength(0);
		answer(config(other, "high"));
		expect(await edit).toBe(false);
		expect((await s.turn()).status).toBe("failed");
		expect(s.options()?.[0]?.currentValue).toBe(other);
		expect(s.prompts).toHaveLength(0);
		expect(await s.adapter.setConfigOption?.("model", pair)).toBe(true);
		expect(s.prompts).toHaveLength(0);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("completed");
		expect(s.prompts).toEqual([draft]);
		await s.adapter.dispose();
	});

	test("rechecks the default pair after a provider mode change", async () => {
		const s = session(config(pair), [], {});
		await s.adapter.startSelections?.();
		s.notify({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
		s.notify({ sessionUpdate: "config_option_update", ...config(other) });
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("retrying the same pair cannot discard the requested effort", async () => {
		const s = session(config(), [
			config(other),
			config(pair),
			config(pair, "high"),
		]);
		await s.adapter.startSelections?.();
		expect(await s.adapter.setConfigOption?.("model", pair)).toBe(false);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.prompts).toHaveLength(0);
		expect(await s.adapter.setConfigOption?.("effort", "high")).toBe(true);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("completed");
		expect(s.prompts).toEqual([draft]);
		await s.adapter.dispose();
	});

	test("requires a fresh report after a mode change even without explicit picks", async () => {
		const s = session(config(pair), [], {});
		await s.adapter.startSelections?.();
		s.notify({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.prompts).toHaveLength(0);
		s.notify({ sessionUpdate: "config_option_update", ...config(pair) });
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("completed");
		expect(s.prompts).toEqual([draft]);
		await s.adapter.dispose();
	});

	test("checks the final mode response against the confirmed lead effort", async () => {
		const modes = {
			currentModeId: "ask",
			availableModes: [{ id: "accept-edits", name: "Code" }],
		};
		const s = session({ ...config(), modes }, [
			config(pair),
			config(pair, "high"),
			config(pair),
		]);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.writes).toEqual([pair, "high", "accept-edits"]);
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test.each([
		"missing",
		"unsupported",
		"unchanged",
		"rejected",
	] as const)("blocks an explicit plan request when the permission mode is %s", async (reason) => {
		const mode = {
			id: "permission",
			category: "mode",
			name: "Permission mode",
			currentValue: "bypass",
			options: [
				{ value: "bypass", name: "Bypass" },
				...(reason === "unsupported" ? [] : [{ value: "plan", name: "Plan" }]),
			],
		};
		const selected = config(pair, "high");
		const initial =
			reason === "missing"
				? selected
				: { configOptions: [...selected.configOptions, mode] };
		const s = session(
			initial,
			[reason === "rejected" ? new Error("denied") : initial],
			{ ...wanted, modeId: "plan" },
		);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(await s.adapter.startSelections?.()).not.toHaveProperty("modeId");
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("requires a mode report even when a v1 mode RPC reconfirms the model and effort", async () => {
		const modes = {
			currentModeId: "bypass",
			availableModes: [{ id: "plan", name: "Plan" }],
		};
		const s = session(
			{ ...config(pair, "high"), modes },
			[config(pair, "high")],
			{ ...wanted, modeId: "plan" },
		);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(await s.adapter.startSelections?.()).not.toHaveProperty("modeId");
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("sends once after the provider confirms the model, effort and explicit mode together", async () => {
		const mode = {
			id: "permission",
			category: "mode",
			name: "Mode",
			options: [
				{ value: "plan", name: "Plan" },
				{ value: "bypass", name: "Bypass" },
			],
		};
		const selected = (
			modelId: string,
			effortId: string,
			currentValue: string,
		) => ({
			configOptions: [
				...config(modelId, effortId).configOptions,
				{ ...mode, currentValue },
			],
		});
		const s = session(
			selected("plain", "medium", "bypass"),
			[
				selected(pair, "medium", "bypass"),
				selected(pair, "high", "bypass"),
				selected(pair, "high", "plan"),
			],
			{ ...wanted, modeId: "plan" },
		);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("completed");
		expect(s.writes).toEqual([pair, "high", "plan"]);
		expect(s.prompts).toEqual([draft]);
		await s.adapter.dispose();
	});

	test("accepts a fresh provider notification before a bare acknowledgement", async () => {
		const s = session(config(pair), [
			(reply) => {
				s.notify({
					sessionUpdate: "config_option_update",
					...config(pair, "high"),
				});
				reply({});
			},
		]);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("completed");
		expect(s.prompts).toEqual([draft]);
		await s.adapter.dispose();
	});

	test("holds an effort change when the provider changes mode before the reply", async () => {
		const s = session(config(pair), [
			(reply) => {
				s.notify({
					sessionUpdate: "current_mode_update",
					currentModeId: "plan",
				});
				reply(config(pair, "high"));
			},
		]);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("serializes live model and effort edits against the refreshed choices", async () => {
		const s = session(config(), [config(pair), config(pair, "high")], {});
		await s.adapter.startSelections?.();
		const selected = s.adapter.setConfigOption?.("model", pair);
		const level = s.adapter.setConfigOption?.("effort", "high");
		s.adapter.prompt(draft);
		expect(await Promise.all([selected, level])).toEqual([true, true]);
		expect((await s.turn()).status).toBe("completed");
		expect(s.writes).toEqual([pair, "high"]);
		expect(s.prompts).toEqual([draft]);
		await s.adapter.dispose();
	});

	test("does not overwrite a conflicting notification with a delayed successful response", async () => {
		const s = session(config(pair), [
			(reply) => {
				s.notify({
					sessionUpdate: "config_option_update",
					...config(other, "high"),
				});
				reply(config(pair, "high"));
			},
		]);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.options()?.[0]?.currentValue).toBe(other);
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("prevents an effort edit from accepting the previous model after an unlisted pair", async () => {
		const s = session(config(other), [config(other, "high")], {});
		await s.adapter.startSelections?.();
		expect(
			await s.adapter.setConfigOption?.("model", "fusion-missing-sidekick-swe"),
		).toBe(false);
		expect(await s.adapter.setConfigOption?.("effort", "high")).toBe(false);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.writes).toEqual([]);
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("rechecks after resolving an attachment", async () => {
		const s = session(config(pair, "high"), [], wanted, async () => {
			s.notify({
				sessionUpdate: "config_option_update",
				...config(other, "high"),
			});
			return { path: "/work/file.txt", mimeType: "text/plain", data: "" };
		});
		s.adapter.prompt([
			...draft,
			{
				type: "attachment",
				attachmentId: "a",
				name: "file.txt",
				mimeType: "text/plain",
			},
		]);
		expect((await s.turn()).status).toBe("failed");
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("allows plain models with no effort setting", async () => {
		const s = session(
			{ configOptions: [{ ...model, currentValue: "plain" }] },
			[],
			{},
		);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("completed");
		expect(s.prompts).toEqual([draft]);
		await s.adapter.dispose();
	});

	test("refuses an effort-only start without a confirmed model", async () => {
		const s = session(
			{ configOptions: [model, { ...effort, currentValue: "medium" }] },
			[],
			{ effortId: "high" },
		);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.writes).toHaveLength(0);
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});

	test("holds a default pair without a reported lead effort", async () => {
		const s = session(
			{ configOptions: [{ ...model, currentValue: pair }] },
			[],
			{},
		);
		s.adapter.prompt(draft);
		expect((await s.turn()).status).toBe("failed");
		expect(s.prompts).toHaveLength(0);
		await s.adapter.dispose();
	});
});
