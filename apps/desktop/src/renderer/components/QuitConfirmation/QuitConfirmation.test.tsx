import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, cleanup, fireEvent, render, screen } = await import(
	"@testing-library/react"
);
const {
	QUIT_CONFIRMATION_PRESENT_CHANNEL,
	QUIT_CONFIRMATION_REQUEST_CHANNEL,
	QUIT_CONFIRMATION_RESPONSE_CHANNEL,
} = await import("shared/quit-confirmation-ipc");
const { QuitConfirmation } = await import("./QuitConfirmation");
const { createQuitConfirmation } = await import(
	"main/lib/quit-confirmation/quit-confirmation"
);

type Listener = (value: unknown) => void;

const listeners = new Map<string, Set<Listener>>();
const send = mock((_channel: string, ..._args: unknown[]) => {});

function emit(channel: string, value: unknown) {
	act(() => {
		for (const listener of listeners.get(channel) ?? []) listener(value);
	});
}

const originalApp = window.App;
const originalIpcRenderer = window.ipcRenderer;

beforeEach(() => {
	listeners.clear();
	send.mockClear();
	window.App = { ...originalApp, platform: "win32" } as typeof window.App;
	window.ipcRenderer = {
		...originalIpcRenderer,
		on: (channel: string, listener: Listener) => {
			if (!listeners.has(channel)) listeners.set(channel, new Set());
			listeners.get(channel)?.add(listener);
		},
		off: (channel: string, listener: Listener) => {
			listeners.get(channel)?.delete(listener);
		},
		send,
	} as unknown as typeof window.ipcRenderer;
});

afterEach(() => {
	cleanup();
	window.App = originalApp;
	window.ipcRenderer = originalIpcRenderer;
});

describe("QuitConfirmation", () => {
	test("acks a request without showing it until main presents it", () => {
		render(<QuitConfirmation />);
		emit(QUIT_CONFIRMATION_REQUEST_CHANNEL, {
			requestId: 7,
			displayName: "Paradev",
		});
		expect(send).toHaveBeenCalledWith(QUIT_CONFIRMATION_RESPONSE_CHANNEL, {
			requestId: 7,
			kind: "ack",
		});
		expect(screen.queryByText("Are you sure you want to quit?")).toBeNull();

		emit(QUIT_CONFIRMATION_PRESENT_CHANNEL, { requestId: 7 });
		expect(screen.getByText("Quit Paradev")).toBeTruthy();
	});

	test("never shows a request main did not present", () => {
		render(<QuitConfirmation />);
		emit(QUIT_CONFIRMATION_REQUEST_CHANNEL, {
			requestId: 3,
			displayName: "Paradev",
		});
		emit(QUIT_CONFIRMATION_PRESENT_CHANNEL, { requestId: 99 });
		expect(screen.queryByText("Are you sure you want to quit?")).toBeNull();
	});

	test("a newer request replaces a stored one, so a stale present shows nothing", () => {
		render(<QuitConfirmation />);
		emit(QUIT_CONFIRMATION_REQUEST_CHANNEL, {
			requestId: 1,
			displayName: "First",
		});
		emit(QUIT_CONFIRMATION_REQUEST_CHANNEL, {
			requestId: 2,
			displayName: "Second",
		});
		emit(QUIT_CONFIRMATION_PRESENT_CHANNEL, { requestId: 1 });
		expect(screen.queryByText(/Are you sure/)).toBeNull();

		emit(QUIT_CONFIRMATION_PRESENT_CHANNEL, { requestId: 2 });
		expect(screen.getByText("Quit Second")).toBeTruthy();
	});

	test("a request queued behind a renderer stall never appears after fallback", async () => {
		const confirmation = createQuitConfirmation({ ackTimeoutMs: 5 });
		confirmation.markListening(1);
		const outbox: Array<[string, unknown]> = [];
		const target = {
			id: 1,
			send: (channel: string, payload: unknown) => {
				outbox.push([channel, payload]);
			},
		};
		window.ipcRenderer = {
			...window.ipcRenderer,
			send: (channel: string, payload?: unknown) => {
				if (channel === QUIT_CONFIRMATION_RESPONSE_CHANNEL) {
					confirmation.handleResponse(1, payload);
				}
			},
		} as unknown as typeof window.ipcRenderer;
		render(<QuitConfirmation />);

		const result = confirmation.prompt(target, "Paradev");
		await expect(result).resolves.toBe("unavailable");

		for (const [channel, payload] of outbox) emit(channel, payload);
		expect(screen.queryByText("Are you sure you want to quit?")).toBeNull();
		expect(outbox).toHaveLength(1);
	});

	test("answers quit for the shown request", () => {
		render(<QuitConfirmation />);
		emit(QUIT_CONFIRMATION_REQUEST_CHANNEL, {
			requestId: 5,
			displayName: "Paradev",
		});
		emit(QUIT_CONFIRMATION_PRESENT_CHANNEL, { requestId: 5 });
		fireEvent.click(screen.getByRole("button", { name: "Quit" }));
		expect(send).toHaveBeenCalledWith(QUIT_CONFIRMATION_RESPONSE_CHANNEL, {
			requestId: 5,
			kind: "quit",
		});
		expect(screen.queryByText("Are you sure you want to quit?")).toBeNull();
	});
});
