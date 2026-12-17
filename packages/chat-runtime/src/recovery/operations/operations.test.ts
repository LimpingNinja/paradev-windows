import { describe, expect, test } from "bun:test";
import { createTestRuntime } from "../../testing/testRuntime";
import { OperationStore } from "./operations";

describe("OperationStore retention", () => {
	test("settled prompt payloads are trimmed and stale settled rows pruned", async () => {
		const runtime = createTestRuntime();
		let now = 1_000_000;
		const store = new OperationStore(runtime.db, () => now);

		const { operation } = store.record({
			dedupeKey: "prompt:cmd-1",
			kind: "prompt",
			sessionId: "session-1",
			clientId: "client-1",
			payload: {
				clientId: "client-1",
				content: [{ type: "text", text: "secret size" }],
			},
		});
		const again = store.record({
			dedupeKey: "prompt:cmd-1",
			kind: "prompt",
			sessionId: "session-1",
			clientId: "client-1",
			payload: {
				clientId: "client-1",
				content: [{ type: "text", text: "secret size" }],
			},
		});
		expect(again.operation.operationId).toBe(operation.operationId);
		expect(again.created).toBe(false);

		store.complete(operation.operationId, {
			result: { itemId: "item-1", queued: false },
			state: "settled",
			itemId: "item-1",
		});
		const settled = store.getById(operation.operationId);
		expect(settled?.payloadJson).not.toContain("secret size");
		expect(store.result(settled as never)).toEqual({
			itemId: "item-1",
			queued: false,
		});
		expect(settled?.payloadDigest).toBe(operation.payloadDigest);

		const pending = store.record({
			dedupeKey: "prompt:cmd-2",
			kind: "prompt",
			sessionId: "session-1",
			payload: { content: [] },
		}).operation;

		now += 31 * 24 * 60 * 60 * 1000;
		expect(store.pruneSettled()).toBe(1);
		expect(store.getById(operation.operationId)).toBeNull();
		expect(store.getById(pending.operationId)).not.toBeNull();

		await runtime.dispose();
	});
});
