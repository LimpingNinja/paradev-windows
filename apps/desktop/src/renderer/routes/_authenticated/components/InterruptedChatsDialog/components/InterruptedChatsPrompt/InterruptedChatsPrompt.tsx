import { Plural, Trans } from "@lingui/react/macro";
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@superset/ui/alert-dialog";
import { Button } from "@superset/ui/button";
import { workspaceTrpc } from "@superset/workspace-client";
import { useState } from "react";
import { BlockedChatsList } from "../BlockedChatsList";

const queryOptions = {
	retry: false,
	staleTime: Number.POSITIVE_INFINITY,
	refetchOnWindowFocus: false,
} as const;

export function InterruptedChatsPrompt() {
	const [answered, setAnswered] = useState(false);
	// Hosts that predate a procedure answer with an error; that reads as none.
	const closed = workspaceTrpc.sessions.closedMidTurn.useQuery(
		undefined,
		queryOptions,
	);
	const blocked = workspaceTrpc.sessions.blockedClosedMidTurn.useQuery(
		undefined,
		queryOptions,
	);
	const resume = workspaceTrpc.sessions.resumeClosedMidTurn.useMutation();
	const keepPaused =
		workspaceTrpc.sessions.keepClosedMidTurnPaused.useMutation();
	const refetchBoth = () => {
		void closed.refetch();
		void blocked.refetch();
	};
	const retry = workspaceTrpc.sessions.retryClosedMidTurn.useMutation({
		onSettled: refetchBoth,
	});
	const discard = workspaceTrpc.sessions.discardClosedMidTurn.useMutation({
		onSettled: refetchBoth,
	});

	const count = closed.data?.length ?? 0;
	const blockedChats = blocked.data ?? [];
	if (answered || (count === 0 && blockedChats.length === 0)) return null;

	const pending = resume.isPending || keepPaused.isPending;
	const failed =
		resume.isError || keepPaused.isError || retry.isError || discard.isError;
	const answer = (action: typeof resume | typeof keepPaused) => {
		if (pending) return;
		action.mutate(undefined, {
			onSuccess: () => {
				if (action === keepPaused) setAnswered(true);
				else refetchBoth();
			},
		});
	};
	const actingSessionId = retry.isPending
		? retry.variables?.sessionId
		: discard.isPending
			? discard.variables?.sessionId
			: null;

	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open) answer(keepPaused);
			}}
		>
			<AlertDialogContent className="sm:max-w-[420px]">
				<form
					onSubmit={(event) => {
						event.preventDefault();
						answer(resume);
					}}
				>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{count > 0 ? (
								<Plural
									value={count}
									one="Resume # chat?"
									other="Resume # chats?"
								/>
							) : (
								<Trans>Some chats could not resume</Trans>
							)}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{count > 0 ? (
								<Plural
									value={count}
									one="This chat hadn't finished when Paradev closed"
									other="These chats hadn't finished when Paradev closed"
								/>
							) : (
								<Trans>
									These chats hadn't finished when Paradev closed, and something
									must be fixed before they can continue.
								</Trans>
							)}
						</AlertDialogDescription>
						{failed && (
							<p className="text-destructive text-sm">
								<Trans>Something went wrong. Please try again.</Trans>
							</p>
						)}
					</AlertDialogHeader>
					<BlockedChatsList
						chats={blockedChats}
						pendingSessionId={actingSessionId}
						onRetry={(sessionId, resendConfirmed) =>
							retry.mutate({ sessionId, resendConfirmed })
						}
						onDiscard={(sessionId) => discard.mutate({ sessionId })}
					/>
					<p className="mt-3 text-muted-foreground text-xs">
						<Trans>
							Keeping chats paused saves their queued prompts, so they can be
							offered again the next time Paradev opens.
						</Trans>
					</p>
					<AlertDialogFooter className="mt-4">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={pending}
							onClick={() => answer(keepPaused)}
						>
							<Trans>Keep paused</Trans>
						</Button>
						{count > 0 && (
							<Button type="submit" size="sm" autoFocus disabled={pending}>
								<Trans>Resume</Trans>
							</Button>
						)}
					</AlertDialogFooter>
				</form>
			</AlertDialogContent>
		</AlertDialog>
	);
}
