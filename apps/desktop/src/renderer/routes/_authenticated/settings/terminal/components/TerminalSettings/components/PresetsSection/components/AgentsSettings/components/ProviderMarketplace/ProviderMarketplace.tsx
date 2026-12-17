import { Trans, useLingui } from "@lingui/react/macro";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { Skeleton } from "@superset/ui/skeleton";
import { AlertTriangle, Computer, RefreshCw, Store } from "lucide-react";
import { useMemo, useState } from "react";
import {
	type CatalogPreview,
	type CatalogStageResult,
	CatalogStaging,
} from "./components/CatalogStaging";
import {
	PackImport,
	type PackPreview,
	type PackStageResult,
} from "./components/PackImport";
import { ProviderCard } from "./components/ProviderCard";
import {
	groupProviderListings,
	type ProviderManageAction,
} from "./utils/providerActions";

export interface ProviderManageInput {
	id: string;
	action: ProviderManageAction;
	digest: string;
	expectedActiveDigest?: string | null;
}

interface ProviderMarketplaceProps {
	providers: ProviderDescriptor[];
	canManage: boolean;
	hostUrl: string | null;
	isLoading?: boolean;
	/** Set when the host does not answer the provider API; legacy agent settings stay available. */
	unavailableMessage?: string | null;
	pendingKey: string | null;
	onManage: (input: ProviderManageInput) => void;
	onRefresh: () => void;
	onPreviewCatalog?: (input: { url: string }) => Promise<CatalogPreview>;
	onStageProvider?: (input: {
		url: string;
		id: string;
		digest: string;
	}) => Promise<CatalogStageResult>;
	onPreviewPack?: (input: { content: string }) => Promise<PackPreview>;
	onStagePack?: (input: {
		content: string;
		expectedDigest: string;
		trustUnsigned?: boolean;
	}) => Promise<PackStageResult>;
}

export function ProviderMarketplace({
	providers,
	canManage,
	hostUrl,
	isLoading = false,
	unavailableMessage = null,
	pendingKey,
	onManage,
	onRefresh,
	onPreviewCatalog,
	onStageProvider,
	onPreviewPack,
	onStagePack,
}: ProviderMarketplaceProps) {
	const { t } = useLingui();
	const [query, setQuery] = useState("");
	const listings = useMemo(() => groupProviderListings(providers), [providers]);
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return listings;
		return listings.filter(
			(listing) =>
				listing.provider.label.toLowerCase().includes(q) ||
				listing.provider.publisher.toLowerCase().includes(q) ||
				listing.provider.description.toLowerCase().includes(q) ||
				listing.provider.id.toLowerCase().includes(q),
		);
	}, [listings, query]);
	const installed = filtered.filter(
		(listing) => listing.provider.source !== "catalog",
	);
	const available = filtered.filter(
		(listing) => listing.provider.source === "catalog",
	);
	const hostLabel = hostUrl ?? t({ message: "No host connected" });

	return (
		<div className="mx-auto w-full max-w-3xl p-6">
			<div className="mb-6 flex items-start gap-3">
				<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
					<Store className="size-5" />
				</span>
				<div className="min-w-0 flex-1">
					<h2 className="text-xl font-semibold">
						<Trans>Chat Agent Marketplace</Trans>
					</h2>
					<p className="mt-0.5 text-sm text-muted-foreground">
						<Trans>
							Add chat agents to the host that runs your agents. Each install
							needs your approval on that host.
						</Trans>
					</p>
				</div>
				<Button
					size="sm"
					variant="outline"
					onClick={onRefresh}
					disabled={isLoading}
					className="shrink-0 gap-1.5"
				>
					<RefreshCw className="size-3.5" />
					<Trans>Refresh</Trans>
				</Button>
			</div>

			<div className="mb-4 flex items-center gap-2 rounded-md border p-3 text-xs">
				<Computer className="size-4 shrink-0 text-muted-foreground" />
				<div className="min-w-0">
					<p className="font-medium">
						<Trans>Current host</Trans>
					</p>
					<p
						className="truncate font-mono text-muted-foreground"
						title={hostLabel}
					>
						{hostLabel}
					</p>
					<p className="mt-0.5 text-muted-foreground">
						{canManage ? (
							<Trans>
								This is the same host your agent settings use. Providers install
								only on this host.
							</Trans>
						) : (
							<Trans>
								This is the same host your agent settings use. You can view
								providers, but only the owner of this host can install or change
								them.
							</Trans>
						)}
					</p>
				</div>
			</div>

			{unavailableMessage ? (
				<div
					className="mb-4 flex gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-xs"
					role="alert"
				>
					<AlertTriangle className="size-4 shrink-0" />
					<div>
						<p className="font-medium">
							<Trans>
								Chat Agent Marketplace is not available on this host yet
							</Trans>
						</p>
						<p className="mt-0.5 text-muted-foreground">{unavailableMessage}</p>
						<p className="mt-1 text-muted-foreground">
							<Trans>
								Your existing agents still work. Use the agent list to add, edit
								and remove agents the usual way.
							</Trans>
						</p>
					</div>
				</div>
			) : null}

			<PackImport
				canManage={canManage}
				disabledReason={unavailableMessage}
				onPreviewPack={onPreviewPack}
				onStagePack={onStagePack}
				onStaged={() => onRefresh()}
			/>

			<CatalogStaging
				canManage={canManage}
				disabledReason={unavailableMessage}
				onPreviewCatalog={onPreviewCatalog}
				onStageProvider={onStageProvider}
				onStaged={() => onRefresh()}
			/>

			<Input
				value={query}
				onChange={(event) => setQuery(event.target.value)}
				placeholder={t({ message: "Search providers..." })}
				aria-label={t({ message: "Search providers" })}
				className="mb-6"
			/>

			{isLoading ? (
				<div className="space-y-3">
					{[0, 1, 2].map((item) => (
						<Skeleton key={item} className="h-36 w-full" />
					))}
				</div>
			) : listings.length === 0 ? (
				<div className="rounded-md border border-dashed p-6 text-center">
					<h3 className="text-sm font-medium">
						<Trans>No providers on this host yet</Trans>
					</h3>
					<p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
						<Trans>
							Built-in and installed providers will appear here. Your existing
							agents in the list still work if this host does not offer
							downloadable providers yet.
						</Trans>
					</p>
				</div>
			) : filtered.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					{t({ message: `No providers match "${query}".` })}
				</p>
			) : (
				<div className="space-y-8">
					{installed.length > 0 ? (
						<section className="space-y-3">
							<h3 className="text-sm font-medium">
								<Trans>On this host</Trans>
							</h3>
							{installed.map((listing) => (
								<ProviderCard
									key={`${listing.provider.source}:${listing.provider.id}:${listing.provider.digest}`}
									listing={listing}
									canManage={canManage}
									hostLabel={hostLabel}
									pendingKey={pendingKey}
									onManage={onManage}
									onRefresh={onRefresh}
								/>
							))}
						</section>
					) : null}
					{available.length > 0 ? (
						<section className="space-y-3">
							<h3 className="text-sm font-medium">
								<Trans>Available to install</Trans>
							</h3>
							{available.map((listing) => (
								<ProviderCard
									key={`${listing.provider.source}:${listing.provider.id}:${listing.provider.digest}`}
									listing={listing}
									canManage={canManage}
									hostLabel={hostLabel}
									pendingKey={pendingKey}
									onManage={onManage}
									onRefresh={onRefresh}
								/>
							))}
						</section>
					) : null}
				</div>
			)}
		</div>
	);
}
