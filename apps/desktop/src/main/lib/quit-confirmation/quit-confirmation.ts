import {
	QUIT_CONFIRMATION_REQUEST_CHANNEL,
	type QuitConfirmationRequest,
	type QuitConfirmationResponse,
} from "shared/quit-confirmation-ipc";

export type QuitConfirmationResult = "quit" | "cancel" | "unavailable";

interface QuitConfirmationTarget {
	id: number;
	send: (channel: string, request: QuitConfirmationRequest) => void;
}

interface PendingPrompt {
	requestId: number;
	targetId: number;
	resolve: (result: QuitConfirmationResult) => void;
	promise: Promise<QuitConfirmationResult>;
	ackTimer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_ACK_TIMEOUT_MS = 1000;

function isQuitConfirmationResponse(
	value: unknown,
): value is QuitConfirmationResponse {
	if (typeof value !== "object" || value === null) return false;
	const response = value as Partial<QuitConfirmationResponse>;
	return (
		typeof response.requestId === "number" &&
		(response.kind === "shown" ||
			response.kind === "quit" ||
			response.kind === "cancel")
	);
}

/**
 * One quit prompt at a time, shown by one window's renderer. A renderer
 * that never acks, reloads, or dies settles as "unavailable" so the caller
 * can fall back instead of holding the quit forever.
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
		if (pending?.targetId === id) settle("unavailable");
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
				targetId: target.id,
				resolve: resolvePrompt,
				promise,
				ackTimer: setTimeout(() => settle("unavailable"), ackTimeoutMs),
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
			if (senderId !== pending.targetId) return;
			if (value.requestId !== pending.requestId) return;
			if (value.kind === "shown") {
				if (pending.ackTimer) clearTimeout(pending.ackTimer);
				pending.ackTimer = null;
				return;
			}
			settle(value.kind);
		},
	};
}
