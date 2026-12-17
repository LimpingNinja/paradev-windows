import { useCallback, useEffect, useRef, useState } from "react";
import {
	QUIT_CONFIRMATION_PRESENT_CHANNEL,
	QUIT_CONFIRMATION_READY_CHANNEL,
	QUIT_CONFIRMATION_REQUEST_CHANNEL,
	QUIT_CONFIRMATION_RESPONSE_CHANNEL,
	type QuitConfirmationRequest,
	type QuitConfirmationResponseKind,
} from "shared/quit-confirmation-ipc";
import { QuitConfirmationDialog } from "./components/QuitConfirmationDialog";

function isQuitConfirmationRequest(
	value: unknown,
): value is QuitConfirmationRequest {
	if (typeof value !== "object" || value === null) return false;
	const request = value as Partial<QuitConfirmationRequest>;
	return (
		typeof request.requestId === "number" &&
		typeof request.displayName === "string"
	);
}

function requestIdOf(value: unknown): number | null {
	if (typeof value !== "object" || value === null) return null;
	const requestId = (value as { requestId?: unknown }).requestId;
	return typeof requestId === "number" ? requestId : null;
}

/**
 * Windows only: main holds the quit while this window shows the prompt. A
 * request is only stored and acked here; main answers the ack with a
 * "present" for the same id, and only that may open the dialog, so a
 * request that main already gave up on can never appear.
 */
export function QuitConfirmation() {
	const [request, setRequest] = useState<QuitConfirmationRequest | null>(null);
	const storedRef = useRef<QuitConfirmationRequest | null>(null);
	const shownRef = useRef<QuitConfirmationRequest | null>(null);

	const respond = useCallback((kind: QuitConfirmationResponseKind) => {
		const current = shownRef.current;
		if (!current) return;
		shownRef.current = null;
		storedRef.current = null;
		setRequest(null);
		window.ipcRenderer?.send(QUIT_CONFIRMATION_RESPONSE_CHANNEL, {
			requestId: current.requestId,
			kind,
		});
	}, []);

	useEffect(() => {
		const ipcRenderer = window.ipcRenderer;
		if (!ipcRenderer || window.App?.platform !== "win32") return;

		const handleRequest = (value: unknown) => {
			if (!isQuitConfirmationRequest(value)) return;
			if (shownRef.current) return;
			storedRef.current = value;
			ipcRenderer.send(QUIT_CONFIRMATION_RESPONSE_CHANNEL, {
				requestId: value.requestId,
				kind: "ack",
			});
		};

		const handlePresent = (value: unknown) => {
			const stored = storedRef.current;
			if (!stored || stored.requestId !== requestIdOf(value)) return;
			shownRef.current = stored;
			setRequest(stored);
		};

		ipcRenderer.on(QUIT_CONFIRMATION_REQUEST_CHANNEL, handleRequest);
		ipcRenderer.on(QUIT_CONFIRMATION_PRESENT_CHANNEL, handlePresent);
		ipcRenderer.send(QUIT_CONFIRMATION_READY_CHANNEL);
		return () => {
			ipcRenderer.off(QUIT_CONFIRMATION_REQUEST_CHANNEL, handleRequest);
			ipcRenderer.off(QUIT_CONFIRMATION_PRESENT_CHANNEL, handlePresent);
		};
	}, []);

	if (!request) return null;

	return (
		<QuitConfirmationDialog
			open
			displayName={request.displayName}
			onConfirm={() => respond("quit")}
			onCancel={() => respond("cancel")}
		/>
	);
}
