import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@superset/ui/badge";
import { Button } from "@superset/ui/button";
import { AlertTriangle, Bot } from "lucide-react";
import { useState } from "react";
import { AgentIcon } from "renderer/components/AgentIcon";
import {
	actionDigest,
	actionProvider,
	activeDigest,
	compareVersions,
	isConsentStale,
	type ProviderListing,
	type ProviderManageAction,
	providerActions,
	providerStateTone,
} from "../../utils/providerActions";
import { accessLabel, ProviderCapabilityBadges } from "../ProviderAccessInfo";
import {
	actionLabel,
	ProviderConsentDialog,
	type ProviderConsentRequest,
} from "../ProviderConsentDialog";

interface ProviderCardProps {
	listing: ProviderListing;
	canManage: boolean;
	hostLabel: string;
	pendingKey: string | null;
	onManage: (input: {
		id: string;
		action: ProviderManageAction;
		digest: string;
		expectedActiveDigest?: string | null;
	}) => void;
	onRefresh?: () => void;
}

export function stateLabel(
	state: ProviderListing["provider"]["state"],
	t: ReturnType<typeof useLingui>["t"],
): string {
	switch (state) {
		case "ready":
			return t({ message: "Ready" });
		case "disabled":
			return t({ message: "Disabled" });
		case "unavailable":
			return t({ message: "Unavailable" });
		case "available":
			return t({ message: "Available to install" });
		case "incompatible":
			return t({ message: "Incompatible" });
		case "signed-out":
			return t({ message: "Sign-in needed" });
	}
}

export function sourceLabel(
	source: ProviderListing["provider"]["source"],
	t: ReturnType<typeof useLingui>["t"],
): string {
	switch (source) {
		case "builtin":
			return t({ message: "Built in" });
		case "installed":
			return t({ message: "Installed" });
		case "catalog":
			return t({ message: "Catalog" });
	}
}

export function ProviderCard({
	listing,
	canManage,
	hostLabel,
	pendingKey,
	onManage,
	onRefresh,
}: ProviderCardProps) {
	const { t } = useLingui();
	const [request, setRequest] = useState<ProviderConsentRequest | null>(null);
	const [isStale, setIsStale] = useState(false);
	const { provider, update } = listing;
	const actions = providerActions(listing, canManage);
	const isPending = pendingKey?.startsWith(`${provider.id}:`) ?? false;

	const openConsent = (action: ProviderManageAction) => {
		setIsStale(false);
		setRequest({
			action,
			provider: actionProvider(listing, action),
			digest: actionDigest(listing, action),
			expectedActiveDigest: activeDigest(listing),
		});
	};

	const stagedVersions = listing.versions;
	const primaryActions =
		stagedVersions.length > 0
			? actions.filter((action) => action !== "update" && action !== "rollback")
			: actions;

	const openVersionConsent = (version: ProviderListing["provider"]) => {
		const compared =
			provider.source === "installed"
				? compareVersions(version.version, provider.version)
				: 0;
		const action: ProviderManageAction =
			provider.source !== "installed"
				? "install"
				: compared > 0
					? "update"
					: compared < 0
						? "rollback"
						: "install";
		setIsStale(false);
		setRequest({
			action,
			provider: version,
			digest: version.digest,
			expectedActiveDigest: activeDigest(listing),
		});
	};

	const versionActionLabel = (version: ProviderListing["provider"]) => {
		if (provider.source !== "installed")
			return t({ message: `Install version ${version.version}` });
		const compared = compareVersions(version.version, provider.version);
		if (compared > 0) return t({ message: `Update to ${version.version}` });
		if (compared < 0) return t({ message: `Roll back to ${version.version}` });
		return t({ message: `Reinstall version ${version.version}` });
	};

	return (
		<article className="rounded-lg border bg-card p-4">
			{isStale ? (
				<p
					className="mb-3 flex gap-2 rounded-md bg-destructive/10 p-2.5 text-xs text-destructive"
					role="alert"
				>
					<AlertTriangle className="size-3.5 shrink-0" />
					<Trans>
						This provider changed while you were reviewing it, so nothing was
						applied. The listing has been refreshed, so review the current
						version before you try again.
					</Trans>
				</p>
			) : null}
			<div className="flex items-start gap-3">
				{provider.iconUrl ? (
					<img
						src={provider.iconUrl}
						alt=""
						className="size-9 shrink-0 object-contain"
					/>
				) : (
					<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
						<AgentIcon presetId={provider.id} className="size-5" />
					</span>
				)}
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<h3 className="truncate text-sm font-semibold">{provider.label}</h3>
						<Badge variant={providerStateTone(provider.state)}>
							{stateLabel(provider.state, t)}
						</Badge>
						<Badge variant="outline">{sourceLabel(provider.source, t)}</Badge>
						{update ? (
							<Badge variant="secondary">
								{t({ message: `Update ${update.version} available` })}
							</Badge>
						) : null}
					</div>
					<p className="mt-0.5 text-xs text-muted-foreground">
						{provider.publisher} · {t({ message: "version" })}{" "}
						{provider.version}
					</p>
					{provider.description ? (
						<p className="mt-2 text-sm text-muted-foreground">
							{provider.description}
						</p>
					) : null}
				</div>
			</div>

			{provider.detail ? (
				<p className="mt-3 flex gap-2 rounded-md bg-destructive/10 p-2.5 text-xs text-destructive">
					<AlertTriangle className="size-3.5 shrink-0" />
					<span>{provider.detail}</span>
				</p>
			) : null}

			{provider.state === "disabled" ? (
				<p className="mt-3 rounded-md bg-muted p-2.5 text-xs text-muted-foreground">
					<Trans>
						Disabled on this host. Existing chats stay readable, but new chats
						cannot start with this provider until you enable it.
					</Trans>
				</p>
			) : null}

			<dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
				<dt className="text-muted-foreground">
					<Trans>Required program</Trans>
				</dt>
				<dd className="font-mono">
					{provider.binary}
					{provider.minVersion ? ` ${provider.minVersion}+` : ""}
				</dd>
				<dt className="text-muted-foreground">
					<Trans>Package</Trans>
				</dt>
				<dd className="truncate font-mono" title={provider.digest}>
					{provider.digest}
				</dd>
			</dl>

			{provider.models && provider.models.length > 0 ? (
				<p className="mt-3 text-xs text-muted-foreground">
					<Trans>Models:</Trans>{" "}
					{provider.models
						.slice(0, 4)
						.map((model) => model.label)
						.join(", ")}
					{provider.models.length > 4 ? ` +${provider.models.length - 4}` : ""}
				</p>
			) : null}

			<div className="mt-3 space-y-2">
				<ProviderCapabilityBadges capabilities={provider.capabilities} />
				<div className="flex flex-wrap gap-1">
					{provider.access.map((item) => (
						<Badge key={item} variant="outline" className="font-normal">
							{accessLabel(item, t)}
						</Badge>
					))}
				</div>
			</div>

			{provider.state === "signed-out" && provider.signInCommand ? (
				<p className="mt-3 text-xs text-muted-foreground">
					<Trans>To sign in, run this on the host:</Trans>{" "}
					<code className="rounded bg-muted px-1 py-0.5 font-mono">
						{provider.signInCommand}
					</code>
				</p>
			) : null}

			<div className="mt-4 flex flex-wrap items-center gap-2">
				{provider.source === "builtin" ? (
					<p className="flex items-center gap-1.5 text-xs text-muted-foreground">
						<Bot className="size-3.5" />
						<Trans>
							Built into Paradev. Manage its profile in the agent list.
						</Trans>
					</p>
				) : !canManage ? (
					<p className="text-xs text-muted-foreground">
						<Trans>
							You can view providers here. Install and change them from the
							machine that runs this host.
						</Trans>
					</p>
				) : primaryActions.length === 0 && stagedVersions.length === 0 ? (
					<p className="text-xs text-muted-foreground">
						<Trans>
							No install action is available for this provider on this host.
						</Trans>
					</p>
				) : (
					primaryActions.map((action, index) => (
						<Button
							key={action}
							size="sm"
							variant={
								action === "remove"
									? "destructive"
									: index === 0
										? "default"
										: "outline"
							}
							disabled={isPending}
							onClick={() => openConsent(action)}
						>
							{action === "update" && update
								? t({ message: `Update to ${update.version}` })
								: actionLabel(action, t)}
						</Button>
					))
				)}
			</div>

			{canManage &&
			provider.source !== "builtin" &&
			stagedVersions.length > 0 ? (
				<div className="mt-4 border-t pt-3">
					<h4 className="text-xs font-medium">
						<Trans>Staged versions on this host</Trans>
					</h4>
					<p className="mt-0.5 text-xs text-muted-foreground">
						<Trans>
							These versions are downloaded and verified, but none runs until
							you approve its access.
						</Trans>
					</p>
					<ul className="mt-2 space-y-2">
						{stagedVersions.map((version) => (
							<li
								key={version.digest}
								className="flex flex-wrap items-center gap-2 text-xs"
							>
								<span className="font-medium">
									{t({ message: "version" })} {version.version}
								</span>
								<span className="text-muted-foreground">
									{version.publisher}
								</span>
								<span
									className="min-w-0 flex-1 truncate font-mono text-muted-foreground"
									title={version.digest}
								>
									{version.digest}
								</span>
								<Button
									size="sm"
									variant="outline"
									disabled={isPending}
									onClick={() => openVersionConsent(version)}
								>
									{versionActionLabel(version)}
								</Button>
							</li>
						))}
					</ul>
				</div>
			) : null}

			<ProviderConsentDialog
				key={
					request
						? `${request.action}:${request.digest}:${request.provider.id}`
						: "closed"
				}
				request={request}
				hostLabel={hostLabel}
				isPending={isPending}
				onCancel={() => setRequest(null)}
				onConfirm={(confirmed) => {
					setRequest(null);
					if (isConsentStale(listing, confirmed)) {
						setIsStale(true);
						onRefresh?.();
						return;
					}
					onManage({
						id: provider.id,
						action: confirmed.action,
						digest: confirmed.digest,
						expectedActiveDigest: confirmed.expectedActiveDigest ?? null,
					});
				}}
			/>
		</article>
	);
}
