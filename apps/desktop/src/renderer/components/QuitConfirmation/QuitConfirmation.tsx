import { useCallback, useEffect, useRef, useState } from "react";
import {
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

/** Windows only: main holds the quit while this window shows the prompt. */
export function QuitConfirmation() {
	const [request, setRequest] = useState<QuitConfirmationRequest | null>(null);
	const requestRef = useRef<QuitConfirmationRequest | null>(null);

	const respond = useCallback((kind: QuitConfirmationResponseKind) => {
		const current = requestRef.current;
		if (!current) return;
		requestRef.current = null;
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
			ipcRenderer.send(QUIT_CONFIRMATION_RESPONSE_CHANNEL, {
				requestId: value.requestId,
				kind: "shown",
			});
			requestRef.current = value;
			setRequest(value);
		};

		ipcRenderer.on(QUIT_CONFIRMATION_REQUEST_CHANNEL, handleRequest);
		ipcRenderer.send(QUIT_CONFIRMATION_READY_CHANNEL);
		return () => {
			ipcRenderer.off(QUIT_CONFIRMATION_REQUEST_CHANNEL, handleRequest);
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
