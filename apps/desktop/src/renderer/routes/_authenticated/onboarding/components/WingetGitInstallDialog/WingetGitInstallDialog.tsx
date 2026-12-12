import { Trans } from "@lingui/react/macro";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@superset/ui/dialog";
import { useState } from "react";
import { GitInstallStep } from "./components/GitInstallStep";

interface WingetGitInstallDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function WingetGitInstallDialog({
	open,
	onOpenChange,
}: WingetGitInstallDialogProps) {
	const [attempt, setAttempt] = useState(0);
	return (
		<Dialog open={open} modal onOpenChange={onOpenChange}>
			<DialogContent
				className="gap-4 sm:max-w-[440px]"
				aria-describedby={undefined}
				onInteractOutside={(event) => event.preventDefault()}
				onFocusOutside={(event) => event.preventDefault()}
			>
				<DialogHeader>
					<DialogTitle>
						<Trans>Install Git</Trans>
					</DialogTitle>
				</DialogHeader>
				{open && (
					<GitInstallStep
						key={attempt}
						onInstalled={() => onOpenChange(false)}
						onCancelled={() => onOpenChange(false)}
						onRetry={() => setAttempt((previous) => previous + 1)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
