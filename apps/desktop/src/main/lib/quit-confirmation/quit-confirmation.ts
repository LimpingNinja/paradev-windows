import {
	QUIT_CONFIRMATION_PRESENT_CHANNEL,
	QUIT_CONFIRMATION_REQUEST_CHANNEL,
	type QuitConfirmationPresent,
	type QuitConfirmationRequest,
	type QuitConfirmationResponse,
} from "shared/quit-confirmation-ipc";

export type QuitConfirmationResult = "quit" | "cancel" | "unavailable";

interface QuitConfirmationTarget {
	id: number;
	send: (
		channel: string,
		payload: QuitConfirmationRequest | QuitConfirmationPresent,
	) => void;
}

interface PendingPrompt {
	requestId: number;
	target: QuitConfirmationTarget;
	resolve: (result: QuitConfirmationResult) => void;
	promise: Promise<QuitConfirmationResult>;
	ackTimer: ReturnType<typeof setTimeout> | null;
	acked: boolean;
}

const DEFAULT_ACK_TIMEOUT_MS = 1000;

function isQuitConfirmationResponse(
	value: unknown,
): value is QuitConfirmationResponse {
	if (typeof value !== "object" || value === null) return false;
	const response = value as Partial<QuitConfirmationResponse>;
	return (
		typeof response.requestId === "number" &&
		(response.kind === "ack" ||
			response.kind === "quit" ||
			response.kind === "cancel")
	);
}

/**
 * One quit prompt at a time, shown by one window's renderer. The renderer
 * acks a request before it may show it, and only the ack earns a "present",
 * so a request queued behind a renderer stall can never appear after the
 * caller fell back. A renderer that never acks, reloads, or dies settles
 * as "unavailable" instead of holding the quit forever.
 */
export function createQuitConfirmation(
	options: { ackTimeoutMs?: number } = {},
) {
	const ackTimeoutMs = options.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
	const listening = new Set<number>();
	let nextRequestId = 1;
	let pending: PendingPrompt | null = null;

	function settle(result: QuitConfirmationResult): void {
		if (!pending) return;
		const { resolve, ackTimer } = pending;
		if (ackTimer) clearTimeout(ackTimer);
		pending = null;
		resolve(result);
	}

	function settleIfTarget(id: number): void {
		if (pending?.target.id === id) settle("unavailable");
	}

	return {
		markListening(id: number): void {
			listening.add(id);
		},
		markLoading(id: number): void {
			listening.delete(id);
			settleIfTarget(id);
		},
		forget(id: number): void {
			listening.delete(id);
			settleIfTarget(id);
		},
		isListening(id: number): boolean {
			return listening.has(id);
		},
		prompt(
			target: QuitConfirmationTarget,
			displayName: string,
		): Promise<QuitConfirmationResult> {
			if (pending) return pending.promise;
			if (!listening.has(target.id)) return Promise.resolve("unavailable");

			const requestId = nextRequestId++;
			let resolvePrompt: (result: QuitConfirmationResult) => void = () => {};
			const promise = new Promise<QuitConfirmationResult>((resolve) => {
				resolvePrompt = resolve;
			});
			pending = {
				requestId,
				target,
				resolve: resolvePrompt,
				promise,
				ackTimer: setTimeout(() => settle("unavailable"), ackTimeoutMs),
				acked: false,
			};
			try {
				target.send(QUIT_CONFIRMATION_REQUEST_CHANNEL, {
					requestId,
					displayName,
				});
			} catch {
				settle("unavailable");
			}
			return promise;
		},
		handleResponse(senderId: number, value: unknown): void {
			if (!pending || !isQuitConfirmationResponse(value)) return;
			if (senderId !== pending.target.id) return;
			if (value.requestId !== pending.requestId) return;
			if (value.kind === "ack") {
				if (pending.acked) return;
				pending.acked = true;
				if (pending.ackTimer) clearTimeout(pending.ackTimer);
				pending.ackTimer = null;
				try {
					pending.target.send(QUIT_CONFIRMATION_PRESENT_CHANNEL, {
						requestId: pending.requestId,
					});
				} catch {
					settle("unavailable");
				}
				return;
			}
			settle(value.kind);
		},
	};
}
