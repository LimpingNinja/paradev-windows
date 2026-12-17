import { describe, expect, test } from "bun:test";
import {
	QUIT_CONFIRMATION_REQUEST_CHANNEL,
	type QuitConfirmationRequest,
} from "shared/quit-confirmation-ipc";
import { createQuitConfirmation } from "./quit-confirmation";

function fakeTarget(id = 1) {
	const sent: Array<[string, QuitConfirmationRequest]> = [];
	return {
		sent,
		target: {
			id,
			send: (channel: string, request: QuitConfirmationRequest) => {
				sent.push([channel, request]);
			},
		},
	};
}

describe("createQuitConfirmation", () => {
	test("sends the request to a listening renderer and resolves quit", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 50 });
		const { target, sent } = fakeTarget();
		confirmation.markListening(target.id);

		const result = confirmation.prompt(target, "Paradev");
		expect(sent).toEqual([
			[
				QUIT_CONFIRMATION_REQUEST_CHANNEL,
				{ requestId: 1, displayName: "Paradev" },
			],
		]);

		confirmation.handleResponse(target.id, { requestId: 1, kind: "shown" });
		confirmation.handleResponse(target.id, { requestId: 1, kind: "quit" });
		await expect(result).resolves.toBe("quit");
	});

	test("resolves cancel for a cancel response", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 50 });
		const { target } = fakeTarget();
		confirmation.markListening(target.id);

		const result = confirmation.prompt(target, "Paradev");
		confirmation.handleResponse(target.id, { requestId: 1, kind: "cancel" });
		await expect(result).resolves.toBe("cancel");
	});

	test("does not send to a renderer that is not listening", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 50 });
		const { target, sent } = fakeTarget();

		await expect(confirmation.prompt(target, "Paradev")).resolves.toBe(
			"unavailable",
		);
		expect(sent).toEqual([]);
	});

	test("settles unavailable when the renderer never acks", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 5 });
		const { target } = fakeTarget();
		confirmation.markListening(target.id);

		await expect(confirmation.prompt(target, "Paradev")).resolves.toBe(
			"unavailable",
		);
	});

	test("an acked prompt stays open past the ack timeout", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 5 });
		const { target } = fakeTarget();
		confirmation.markListening(target.id);

		const result = confirmation.prompt(target, "Paradev");
		confirmation.handleResponse(target.id, { requestId: 1, kind: "shown" });
		await new Promise((resolve) => setTimeout(resolve, 15));
		confirmation.handleResponse(target.id, { requestId: 1, kind: "cancel" });
		await expect(result).resolves.toBe("cancel");
	});

	test("settles unavailable when the target window goes away", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 50 });
		const { target } = fakeTarget();
		confirmation.markListening(target.id);

		const result = confirmation.prompt(target, "Paradev");
		confirmation.forget(target.id);
		await expect(result).resolves.toBe("unavailable");
	});

	test("settles unavailable when the target renderer reloads", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 50 });
		const { target } = fakeTarget();
		confirmation.markListening(target.id);

		const result = confirmation.prompt(target, "Paradev");
		confirmation.markLoading(target.id);
		await expect(result).resolves.toBe("unavailable");
		expect(confirmation.isListening(target.id)).toBe(false);
	});

	test("ignores responses from another window or a stale request", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 50 });
		const first = fakeTarget(1);
		const second = fakeTarget(2);
		confirmation.markListening(first.target.id);
		confirmation.markListening(second.target.id);

		const result = confirmation.prompt(first.target, "Paradev");
		confirmation.handleResponse(second.target.id, {
			requestId: 1,
			kind: "quit",
		});
		confirmation.handleResponse(first.target.id, {
			requestId: 99,
			kind: "quit",
		});
		confirmation.handleResponse(first.target.id, "quit");
		confirmation.handleResponse(first.target.id, {
			requestId: 1,
			kind: "cancel",
		});
		await expect(result).resolves.toBe("cancel");
	});

	test("a second prompt while one is open joins the first", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 50 });
		const { target, sent } = fakeTarget();
		confirmation.markListening(target.id);

		const first = confirmation.prompt(target, "Paradev");
		const second = confirmation.prompt(target, "Paradev");
		expect(sent).toHaveLength(1);

		confirmation.handleResponse(target.id, { requestId: 1, kind: "quit" });
		await expect(first).resolves.toBe("quit");
		await expect(second).resolves.toBe("quit");
	});
});
