import { describe, expect, it } from "bun:test";
import type {
	AdapterEvent,
	ProviderWorkerContext,
	SessionConfigOption,
} from "../../sdk/src/index";
import {
	createExampleAdapter,
	depthOptionsForTone,
	EXAMPLE_COMMANDS,
	exampleConfigOptions,
} from "./adapter";

function fakeContext(): ProviderWorkerContext {
	return {
		command: "example-agent",
		env: {},
		cwd: "/tmp/work",
		resolveAttachment: async (part) => ({
			path: `/tmp/${part.name}`,
			mimeType: part.mimeType,
			data: "",
		}),
		pluginMcpServers: () => [],
	};
}

async function collect(
	events: AsyncIterable<AdapterEvent>,
	count: number,
): Promise<AdapterEvent[]> {
	const collected: AdapterEvent[] = [];
	const iterator = events[Symbol.asyncIterator]();
	while (collected.length < count) {
		const next = await iterator.next();
		if (next.done) break;
		collected.push(next.value);
	}
	return collected;
}

function configValue(options: SessionConfigOption[] | undefined, id: string) {
	return options?.find((option) => option.id === id)?.currentValue;
}

describe("example adapter custom controls", () => {
	it("publishes novel commands and dependent config options at start", async () => {
		const adapter = createExampleAdapter(fakeContext());
		const events = adapter.start({ cwd: "/tmp/work" });
		const [started] = await collect(events, 1);
		expect(started?.kind).toBe("session");
		if (started?.kind !== "session") throw new Error("expected session event");
		expect(started.session.harnessSessionId).toStartWith("example-native-");
		expect(started.session.availableCommands).toEqual(EXAMPLE_COMMANDS);
		expect(configValue(started.session.configOptions, "tone")).toBe("balanced");
		expect(configValue(started.session.configOptions, "depth")).toBe(
			"standard",
		);
		await adapter.dispose();
	});

	it("resets depth when a tone change removes the current depth", async () => {
		expect(depthOptionsForTone("concise").map((o) => o.id)).toEqual(["brief"]);
		const adapter = createExampleAdapter(fakeContext());
		const events = adapter.start({ cwd: "/tmp/work" });
		await collect(events, 1);
		expect(await adapter.setConfigOption?.("tone", "concise")).toBe(true);
		const [patch] = await collect(events, 1);
		if (patch?.kind !== "session") throw new Error("expected session patch");
		expect(configValue(patch.session.configOptions, "tone")).toBe("concise");
		expect(configValue(patch.session.configOptions, "depth")).toBe("brief");
		expect(await adapter.setConfigOption?.("depth", "deep")).toBe(false);
		expect(await adapter.setConfigOption?.("tone", "loud")).toBe(false);
		await adapter.dispose();
	});

	it("handles slash commands in the selected tone and depth", async () => {
		const adapter = createExampleAdapter(fakeContext());
		const events = adapter.start({ cwd: "/tmp/work" });
		await collect(events, 1);
		await adapter.setConfigOption?.("tone", "verbose");
		await collect(events, 1);
		adapter.prompt([{ type: "text", text: "/summarize pricing" }]);
		const frames = await collect(events, 3);
		const message = frames.find((event) => event.kind === "item");
		if (message?.kind !== "item") throw new Error("expected item event");
		expect(message.item.kind).toBe("agent_message");
		if (message.item.kind !== "agent_message")
			throw new Error("expected agent message");
		expect(message.item.text).toContain(
			"[verbose/standard] Summary of pricing",
		);
		await adapter.dispose();
	});

	it("starts a steerable background task and stops it by id", async () => {
		const adapter = createExampleAdapter(fakeContext());
		const events = adapter.start({ cwd: "/tmp/work" });
		await collect(events, 1);
		adapter.prompt([{ type: "text", text: "research: provider billing" }]);
		const frames = await collect(events, 4);
		const patch = frames.find(
			(event) =>
				event.kind === "session" &&
				(event.session.backgroundTasks?.length ?? 0) > 0,
		);
		if (patch?.kind !== "session")
			throw new Error("expected background task patch");
		const task = patch.session.backgroundTasks?.[0];
		expect(task?.name).toContain("provider billing");
		expect(task?.canStop).toBe(true);
		if (!task) throw new Error("expected task");
		expect(
			await adapter.steerSubagent?.(task.id, [
				{ type: "text", text: "focus on refunds" },
			]),
		).toBe(true);
		await collect(events, 1);
		expect(await adapter.stopBackgroundTask?.(task.id)).toBe(true);
		const [stopped] = await collect(events, 1);
		if (stopped?.kind !== "session") throw new Error("expected stop patch");
		expect(stopped.session.backgroundTasks?.[0]?.subagentStatus).toBe(
			"stopped",
		);
		expect(await adapter.stopBackgroundTask?.("missing")).toBe(false);
		await adapter.dispose();
	});

	it("discovers models as config options without a Paradev checkout import", async () => {
		const adapter = createExampleAdapter(fakeContext());
		const options = await adapter.discoverModels?.("/tmp/work");
		expect(options).toEqual(
			exampleConfigOptions({
				tone: "balanced",
				depth: "standard",
				modelId: "example-1",
			}),
		);
		await adapter.dispose();
	});
});
