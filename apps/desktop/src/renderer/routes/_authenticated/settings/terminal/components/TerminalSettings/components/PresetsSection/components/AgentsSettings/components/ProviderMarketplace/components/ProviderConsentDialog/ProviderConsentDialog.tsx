import { Trans, useLingui } from "@lingui/react/macro";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@superset/ui/alert-dialog";
import { Checkbox } from "@superset/ui/checkbox";
import { Label } from "@superset/ui/label";
import { useState } from "react";
import {
	isCodeExecutingAction,
	type ProviderManageAction,
} from "../../utils/providerActions";
import {
	ProviderAccessList,
	ProviderCapabilityBadges,
} from "../ProviderAccessInfo";

export interface ProviderConsentRequest {
	action: ProviderManageAction;
	provider: ProviderDescriptor;
	digest: string;
	expectedActiveDigest?: string | null;
}

interface ProviderConsentDialogProps {
	request: ProviderConsentRequest | null;
	hostLabel: string;
	isPending: boolean;
	onCancel: () => void;
	onConfirm: (request: ProviderConsentRequest) => void;
}

export function actionLabel(
	action: ProviderManageAction,
	t: ReturnType<typeof useLingui>["t"],
): string {
	switch (action) {
		case "install":
			return t({ message: "Install" });
		case "update":
			return t({ message: "Update" });
		case "rollback":
			return t({ message: "Roll back" });
		case "remove":
			return t({ message: "Remove" });
		case "enable":
			return t({ message: "Enable" });
		case "disable":
			return t({ message: "Disable" });
	}
}

function actionWarning(
	action: ProviderManageAction,
	t: ReturnType<typeof useLingui>["t"],
): string {
	switch (action) {
		case "install":
			return t({
				message:
					"Installing adds executable code to this host. Only install publishers you trust. The vendor program, account and plan may still be required.",
			});
		case "update":
			return t({
				message:
					"Updating replaces the installed version after you approve it. Work that is already running keeps the version it started with.",
			});
		case "rollback":
			return t({
				message:
					"Rolling back returns to a previous version that is still approved and compatible. If no such version exists, the host will stop and say why.",
			});
		case "remove":
			return t({
				message:
					"Removing deletes the provider package from this host. It does not delete your vendor account, the vendor program, local history or your existing chats.",
			});
		case "enable":
			return t({
				message:
					"Enabling lets new chats start with this provider again. It runs executable code on this host.",
			});
		case "disable":
			return t({
				message:
					"Disabling stops new chats from starting with this provider. Existing chats stay readable and running work is not changed.",
			});
	}
}

export function ProviderConsentDialog({
	request,
	hostLabel,
	isPending,
	onCancel,
	onConfirm,
}: ProviderConsentDialogProps) {
	const { t } = useLingui();
	const [acknowledged, setAcknowledged] = useState(false);

	const provider = request?.provider;
	const needsAcknowledgement = request
		? isCodeExecutingAction(request.action)
		: false;
	const canConfirm = !isPending && (!needsAcknowledgement || acknowledged);

	return (
		<AlertDialog
			open={request !== null}
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
		>
			<AlertDialogContent className="max-h-[85vh] overflow-y-auto">
				{provider && request ? (
					<>
						<AlertDialogHeader>
							<AlertDialogTitle>
								{actionLabel(request.action, t)} {provider.label}?
							</AlertDialogTitle>
							<AlertDialogDescription>
								{actionWarning(request.action, t)}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<div className="space-y-4 text-sm">
							{request.action === "rollback" ? (
								<p className="rounded-md bg-muted p-2.5 text-xs text-muted-foreground">
									<Trans>
										This is the actual version you will return to. Its
										publisher, package and access are shown below, and they may
										differ from the version you run now.
									</Trans>
								</p>
							) : null}
							<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
								<dt className="text-muted-foreground">
									<Trans>Host</Trans>
								</dt>
								<dd className="break-all font-mono">{hostLabel}</dd>
								<dt className="text-muted-foreground">
									<Trans>Publisher</Trans>
								</dt>
								<dd>{provider.publisher}</dd>
								<dt className="text-muted-foreground">
									{request.action === "rollback" ? (
										<Trans>Target version</Trans>
									) : (
										<Trans>Version</Trans>
									)}
								</dt>
								<dd>{provider.version}</dd>
								<dt className="text-muted-foreground">
									<Trans>Package digest</Trans>
								</dt>
								<dd className="break-all font-mono">{request.digest}</dd>
								<dt className="text-muted-foreground">
									<Trans>Required program</Trans>
								</dt>
								<dd className="font-mono">
									{provider.binary}
									{provider.minVersion
										? ` (${t({ message: "version" })} ${provider.minVersion}+)`
										: ""}
								</dd>
							</dl>
							<div className="space-y-2">
								<h4 className="text-xs font-medium">
									<Trans>Access this provider declares</Trans>
								</h4>
								<ProviderAccessList access={provider.access} />
								<p className="text-xs text-muted-foreground">
									<Trans>
										Access limits what the host passes to the provider. A worker
										is trusted code on this host, so this is not an
										operating-system sandbox.
									</Trans>
								</p>
							</div>
							<div className="space-y-2">
								<h4 className="text-xs font-medium">
									<Trans>What it can do</Trans>
								</h4>
								<ProviderCapabilityBadges
									capabilities={provider.capabilities}
								/>
							</div>
							{needsAcknowledgement ? (
								<div className="flex items-start gap-2 rounded-md border p-3">
									<Checkbox
										id="provider-consent"
										checked={acknowledged}
										onCheckedChange={(value) => setAcknowledged(value === true)}
									/>
									<Label
										htmlFor="provider-consent"
										className="text-xs leading-relaxed"
									>
										<Trans>
											I trust this publisher and understand that this provider
											will run code on this host with the access above.
										</Trans>
									</Label>
								</div>
							) : null}
						</div>
						<AlertDialogFooter>
							<AlertDialogCancel disabled={isPending}>
								<Trans>Cancel</Trans>
							</AlertDialogCancel>
							<AlertDialogAction
								disabled={!canConfirm}
								className={
									request.action === "remove"
										? "bg-destructive text-white hover:bg-destructive/90"
										: undefined
								}
								onClick={() => onConfirm(request)}
							>
								{actionLabel(request.action, t)}
							</AlertDialogAction>
						</AlertDialogFooter>
					</>
				) : null}
			</AlertDialogContent>
		</AlertDialog>
	);
}
