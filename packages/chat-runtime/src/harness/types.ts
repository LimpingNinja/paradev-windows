import type { ChatSelections } from "@superset/chat/core";
import type {
	Decision,
	Delta,
	DiscoverSessionsResult,
	Item,
	SessionConfigOption,
	SessionState,
	Turn,
	UserContent,
} from "@superset/chat/protocol";

export type AdapterEvent =
	| { kind: "item"; item: Item; turnId: string }
	| { kind: "delta"; delta: Delta }
	| { kind: "turn"; turn: Turn }
	| { kind: "session"; session: Partial<SessionState> };

export type AttachmentPart = Extract<UserContent, { type: "attachment" }>;

/** `data` is an image's bytes, base64; empty for any other file, which goes by `path`. */
export type ResolvedAttachment = {
	path: string;
	mimeType: string;
	data: string;
};

/** Null when the bytes cannot be had: the adapter tells the agent so. */
export type ResolveAttachment = (
	part: AttachmentPart,
) => Promise<ResolvedAttachment | null>;

export type ChatMcpServer =
	| {
			name: string;
			command: string;
			args: string[];
			env: Record<string, string>;
	  }
	| {
			name: string;
			type: "http" | "sse";
			url: string;
			headers: Record<string, string>;
	  };

export type HarnessStartOptions = ChatSelections & {
	cwd: string;
	/** The host created this session folder and trusts it for agent startup. */
	workspaceTrusted?: boolean;
	/**
	 * `quiet` loads the agent's history without replaying it as items.
	 * `strict` means the native session must exist: when the agent reports it
	 * missing, the adapter fails instead of opening a new session. Set it when
	 * the journal has prior turns, unfinished work or unknown delivery, or when
	 * the host cannot prove the session was never prompted. Omit it, or set it
	 * false, only for a session the host proves was created but never used.
	 */
	resume?: { harnessSessionId: string; quiet?: boolean; strict?: boolean };
};

/** Asks a harness for its own history. Must not open a session. */
export type DiscoverNativeSessionsInput = {
	cwd: string;
	cursor?: string;
};

export interface HarnessAdapter {
	discoverModels?(cwd: string): Promise<SessionConfigOption[]>;
	start(options: HarnessStartOptions): AsyncIterable<AdapterEvent>;
	prompt(content: UserContent[]): void;
	cancelTurn(): void;
	canSteer?(): boolean;
	/** Resolves false when the agent did not accept the prompt, so the caller queues it. */
	steer?(content: UserContent[]): Promise<boolean>;
	respondToApproval(approvalId: string, decision: Decision): void;
	/** Resolves false when the agent refused the mode. */
	setMode(modeId: string): Promise<boolean>;
	/** The start model, effort and mode the agent took. */
	startSelections?(): Promise<ChatSelections>;
	/** Resolves false when the agent refused the change. */
	setConfigOption?(configId: string, value: string): Promise<boolean>;
	/**
	 * Branch this session, returning the harness id of the copy. Absent, or
	 * null, when the harness cannot: the agent has to advertise it.
	 */
	/** With `upToMessageId`, keeps the conversation only through that message, or returns null when it cannot. */
	fork?(cut?: { upToMessageId: string }): Promise<string | null>;
	stopBackgroundTask?(taskId: string): Promise<boolean>;
	steerSubagent?(taskId: string, content: UserContent[]): Promise<boolean>;
	backgroundSubagent?(taskId: string): Promise<boolean>;
	/**
	 * Lists the harness's own sessions. Absent when this harness has no native
	 * history. `supported: false` means the process answered but cannot list.
	 */
	discoverSessions?(
		input: DiscoverNativeSessionsInput,
	): Promise<DiscoverSessionsResult>;
	dispose(): Promise<void>;
}
