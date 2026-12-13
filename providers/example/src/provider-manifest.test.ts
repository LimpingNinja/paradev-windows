import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
	type AdapterEvent,
	type ProviderWorkerContext,
	parseProviderManifest,
} from "../../sdk/src/index";
import { createExampleAdapter } from "./adapter";

const manifest = parseProviderManifest(
	JSON.parse(
		readFileSync(new URL("../provider.json", import.meta.url), "utf8"),
	),
);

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

describe("example provider manifest permission levels", () => {
	it("declares collaborate as ask and review as read-only", () => {
		expect(manifest.startModes?.defaultModeId).toBe("collaborate");
		expect(manifest.startModes?.modes).toEqual([
			{ id: "collaborate", label: "Collaborate", permissionLevel: "ask" },
			{ id: "review", label: "Review", permissionLevel: "read-only" },
		]);
	});

	it("review mode really performs no tool work", async () => {
		const ctx: ProviderWorkerContext = {
			command: "example-agent",
			env: {},
			cwd: "/tmp/work",
			resolveAttachment: async () => null,
			pluginMcpServers: () => [],
		};
		const adapter = createExampleAdapter(ctx);
		const events = adapter.start({ cwd: "/tmp/work", modeId: "review" });
		await collect(events, 1);
		adapter.prompt([
			{ type: "text", text: "Edit every file and run the build" },
		]);
		const turnEvents = await collect(events, 3);
		expect(turnEvents.map((event) => event.kind)).toEqual([
			"turn",
			"item",
			"turn",
		]);
		const item = turnEvents[1];
		expect(item?.kind).toBe("item");
		if (item?.kind === "item") expect(item.item.kind).toBe("agent_message");
		await adapter.dispose();
	});
});
