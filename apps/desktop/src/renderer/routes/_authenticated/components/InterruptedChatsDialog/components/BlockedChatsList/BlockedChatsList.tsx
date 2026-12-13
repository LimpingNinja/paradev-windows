import { Plural, Trans } from "@lingui/react/macro";
import { Button } from "@superset/ui/button";
import { useState } from "react";

export type BlockedChatReason =
	| "missing-provider"
	| "account"
	| "ambiguous"
	| "unverified-terminal";

export type BlockedChat = {
	sessionId: string;
	title: string | null;
	blocked: BlockedChatReason;
	harness: string;
	queuedCount: number;
	pausedCount: number;
	uncertainCount?: number;
	interrupted: boolean;
};

type Confirming = { sessionId: string; action: "retry" | "discard" } | null;

function ReasonText({ chat }: { chat: BlockedChat }) {
	switch (chat.blocked) {
		case "missing-provider":
			return (
				<Trans>
					The agent for this chat is not available on this host. Install or
					re-enable its provider, then try again.
				</Trans>
			);
		case "account":
			return (
				<Trans>
					The account or agent profile this chat used is no longer available.
					Restore it or sign in again, then try again.
				</Trans>
			);
		case "ambiguous":
			return (
				<Trans>
					Paradev could not confirm whether the last prompt reached the agent.
				</Trans>
			);
		case "unverified-terminal":
			return (
				<Trans>
					The reopened pane could not be verified as this chat. Open the chat,
					then try again.
				</Trans>
			);
	}
}

function QueueText({ chat }: { chat: BlockedChat }) {
	const waiting =
		chat.queuedCount + chat.pausedCount + (chat.uncertainCount ?? 0);
	return (
		<span>
			{chat.interrupted && <Trans>Was mid-turn. </Trans>}
			{waiting > 0 ? (
				<Plural
					value={waiting}
					one="# prompt is saved and waiting."
					other="# prompts are saved and waiting."
				/>
			) : (
				<Trans>No prompts are waiting.</Trans>
			)}
		</span>
	);
}

export function BlockedChatsList({
	chats,
	pendingSessionId,
	onRetry,
	onDiscard,
}: {
	chats: BlockedChat[];
	pendingSessionId?: string | null;
	onRetry: (sessionId: string, resendConfirmed?: boolean) => void;
	onDiscard: (sessionId: string) => void;
}) {
	const [confirming, setConfirming] = useState<Confirming>(null);
	if (chats.length === 0) return null;

	return (
		<div className="mt-3">
			<p className="text-sm font-medium">
				<Plural
					value={chats.length}
					one="# chat needs attention"
					other="# chats need attention"
				/>
			</p>
			<ul className="mt-2 flex max-h-56 flex-col gap-2 overflow-y-auto">
				{chats.map((chat) => {
					const pending = pendingSessionId === chat.sessionId;
					const needsConfirmation =
						chat.blocked === "ambiguous" || (chat.uncertainCount ?? 0) > 0;
					const confirm =
						confirming?.sessionId === chat.sessionId ? confirming.action : null;
					return (
						<li
							key={chat.sessionId}
							className="rounded-md border border-border p-2.5"
						>
							<p className="truncate text-sm font-medium">
								{chat.title ?? <Trans>Untitled chat</Trans>}
							</p>
							<p className="mt-0.5 text-muted-foreground text-xs">
								<ReasonText chat={chat} /> <QueueText chat={chat} />
							</p>
							{confirm === "retry" && (
								<p className="mt-1.5 text-xs">
									<Trans>
										Sending again may run the same prompt twice, because Paradev
										cannot tell whether the first send arrived.
									</Trans>
								</p>
							)}
							{confirm === "discard" && (
								<p className="mt-1.5 text-xs">
									<Trans>
										This chat will not be offered again, and its saved prompts
										will not be sent.
									</Trans>
								</p>
							)}
							<div className="mt-2 flex justify-end gap-1.5">
								{confirm === null && (
									<>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={pending}
											onClick={() =>
												setConfirming({
													sessionId: chat.sessionId,
													action: "discard",
												})
											}
										>
											<Trans>Discard</Trans>
										</Button>
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={pending}
											onClick={() => {
												if (needsConfirmation) {
													setConfirming({
														sessionId: chat.sessionId,
														action: "retry",
													});
												} else {
													onRetry(chat.sessionId);
												}
											}}
										>
											{needsConfirmation ? (
												<Trans>Send again…</Trans>
											) : (
												<Trans>Try again</Trans>
											)}
										</Button>
									</>
								)}
								{confirm !== null && (
									<>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={pending}
											onClick={() => setConfirming(null)}
										>
											<Trans>Cancel</Trans>
										</Button>
										<Button
											type="button"
											variant={
												confirm === "discard" ? "destructive" : "default"
											}
											size="sm"
											disabled={pending}
											onClick={() => {
												setConfirming(null);
												if (confirm === "discard") onDiscard(chat.sessionId);
												else onRetry(chat.sessionId, true);
											}}
										>
											{confirm === "discard" ? (
												<Trans>Discard chat</Trans>
											) : (
												<Trans>Send again</Trans>
											)}
										</Button>
									</>
								)}
							</div>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
