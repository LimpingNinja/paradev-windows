import { Trans } from "@lingui/react/macro";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	EnterEnabledAlertDialogContent,
} from "@superset/ui/alert-dialog";
import { Button } from "@superset/ui/button";
import { useEffect, useRef } from "react";

interface QuitConfirmationDialogProps {
	open: boolean;
	displayName: string;
	onConfirm: () => void;
	onCancel: () => void;
}

export function QuitConfirmationDialog({
	open,
	displayName,
	onConfirm,
	onCancel,
}: QuitConfirmationDialogProps) {
	const answeredRef = useRef(false);
	useEffect(() => {
		if (open) answeredRef.current = false;
	}, [open]);

	const answer = (callback: () => void) => () => {
		if (answeredRef.current) return;
		answeredRef.current = true;
		callback();
	};

	return (
		<AlertDialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) answer(onCancel)();
			}}
		>
			<EnterEnabledAlertDialogContent className="max-w-[340px] gap-0 p-0">
				<AlertDialogHeader className="px-4 pt-4 pb-2">
					<AlertDialogTitle className="font-medium">
						<Trans context="quit confirmation dialog title">
							Quit {displayName}
						</Trans>
					</AlertDialogTitle>
					<AlertDialogDescription>
						<Trans>Are you sure you want to quit?</Trans>
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter className="flex-row justify-end gap-2 px-4 pt-2 pb-4">
					<Button
						variant="ghost"
						size="sm"
						className="h-7 px-3 text-xs"
						onClick={answer(onCancel)}
					>
						<Trans>Cancel</Trans>
					</Button>
					<AlertDialogAction
						size="sm"
						className="h-7 px-3 text-xs"
						onClick={answer(onConfirm)}
					>
						<Trans>Quit</Trans>
					</AlertDialogAction>
				</AlertDialogFooter>
			</EnterEnabledAlertDialogContent>
		</AlertDialog>
	);
}
