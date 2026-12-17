export const QUIT_CONFIRMATION_REQUEST_CHANNEL = "quit-confirmation:request";
export const QUIT_CONFIRMATION_PRESENT_CHANNEL = "quit-confirmation:present";
export const QUIT_CONFIRMATION_READY_CHANNEL = "quit-confirmation:ready";
export const QUIT_CONFIRMATION_RESPONSE_CHANNEL = "quit-confirmation:response";

export interface QuitConfirmationRequest {
	requestId: number;
	displayName: string;
}

export interface QuitConfirmationPresent {
	requestId: number;
}

export type QuitConfirmationResponseKind = "ack" | "quit" | "cancel";

export interface QuitConfirmationResponse {
	requestId: number;
	kind: QuitConfirmationResponseKind;
}
