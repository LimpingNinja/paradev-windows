import { Trans, useLingui } from "@lingui/react/macro";
import { isMissingProcedureError } from "@superset/shared/missing-procedure-error";
import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { Label } from "@superset/ui/label";
import { AlertTriangle, Download, Search } from "lucide-react";
import { useState } from "react";
import {
	type CatalogUrlError,
	isCatalogExpired,
	validateCatalogUrl,
} from "./utils/catalogUrl";

export interface CatalogPreviewEntry {
	id: string;
	version: string;
	digest: string;
	label?: string;
	description?: string;
}

export interface CatalogPreview {
	publisher: string;
	expiresAt: string;
	entries: CatalogPreviewEntry[];
}

export interface CatalogStageResult {
	id: string;
	digest: string;
}

interface CatalogStagingProps {
	canManage: boolean;
	/** Set on hosts that cannot stage catalogs; the form stays visible but disabled. */
	disabledReason?: string | null;
	onPreviewCatalog?: (input: { url: string }) => Promise<CatalogPreview>;
	onStageProvider?: (input: {
		url: string;
		id: string;
		digest: string;
	}) => Promise<CatalogStageResult>;
	onStaged?: (result: CatalogStageResult) => void;
}

function errorText(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

export function CatalogStaging({
	canManage,
	disabledReason = null,
	onPreviewCatalog,
	onStageProvider,
	onStaged,
}: CatalogStagingProps) {
	const { t } = useLingui();
	const [url, setUrl] = useState("");
	const [urlError, setUrlError] = useState<CatalogUrlError | null>(null);
	const [preview, setPreview] = useState<CatalogPreview | null>(null);
	const [previewUrl, setPreviewUrl] = useState("");
	const [previewError, setPreviewError] = useState<string | null>(null);
	const [stageError, setStageError] = useState<string | null>(null);
	const [stagedDigests, setStagedDigests] = useState<ReadonlySet<string>>(
		new Set(),
	);
	const [isInspecting, setIsInspecting] = useState(false);
	const [stagingDigest, setStagingDigest] = useState<string | null>(null);
	const [isUnsupported, setIsUnsupported] = useState(false);

	const transportMissing = !onPreviewCatalog || !onStageProvider;
	const formDisabled =
		!canManage || disabledReason !== null || transportMissing || isUnsupported;
	const expired = preview ? isCatalogExpired(preview.expiresAt) : false;

	const urlErrorText =
		urlError === "empty"
			? t({ message: "Enter a catalog address." })
			: urlError === "not-https"
				? t({
						message: "Use an HTTPS catalog address. Plain HTTP is not allowed.",
					})
				: urlError === "invalid"
					? t({
							message:
								"Enter a complete catalog address, such as https://example.com/catalog.json.",
						})
					: null;

	const handleInspect = async () => {
		const validation = validateCatalogUrl(url);
		if (!validation.ok) {
			setUrlError(validation.error);
			setPreview(null);
			return;
		}
		if (!onPreviewCatalog) return;
		setUrlError(null);
		setPreviewError(null);
		setStageError(null);
		setIsInspecting(true);
		try {
			const result = await onPreviewCatalog({ url: validation.url });
			setPreview(result);
			setPreviewUrl(validation.url);
			setStagedDigests(new Set());
		} catch (error) {
			setPreview(null);
			if (isMissingProcedureError(error)) {
				setIsUnsupported(true);
			} else {
				setPreviewError(
					errorText(
						error,
						t({
							message:
								"This catalog could not be verified. Check the address and try again.",
						}),
					),
				);
			}
		} finally {
			setIsInspecting(false);
		}
	};

	const handleStage = async (entry: CatalogPreviewEntry) => {
		if (!onStageProvider) return;
		setStageError(null);
		setStagingDigest(entry.digest);
		try {
			const result = await onStageProvider({
				url: previewUrl,
				id: entry.id,
				digest: entry.digest,
			});
			setStagedDigests((current) => new Set([...current, result.digest]));
			onStaged?.(result);
		} catch (error) {
			if (isMissingProcedureError(error)) {
				setIsUnsupported(true);
			} else {
				setStageError(
					errorText(
						error,
						t({ message: "This version could not be staged. Try again." }),
					),
				);
			}
		} finally {
			setStagingDigest(null);
		}
	};

	return (
		<section
			aria-labelledby="catalog-staging-heading"
			className="mb-6 rounded-lg border p-4"
		>
			<h3 id="catalog-staging-heading" className="text-sm font-semibold">
				<Trans>Add providers from a catalog</Trans>
			</h3>
			<p className="mt-1 text-xs text-muted-foreground">
				<Trans>
					Enter a signed HTTPS catalog address to see its verified providers.
					Inspecting a catalog installs nothing and does not trust its
					publisher. Staging only downloads a verified package to this host, and
					you still approve its access before it can run.
				</Trans>
			</p>

			{!canManage ? (
				<p
					className="mt-3 rounded-md bg-muted p-2.5 text-xs text-muted-foreground"
					role="note"
				>
					<Trans>
						Only a local management user on this host can add providers from a
						catalog. You can still view the providers below.
					</Trans>
				</p>
			) : disabledReason || transportMissing || isUnsupported ? (
				<p
					className="mt-3 flex gap-2 rounded-md bg-muted p-2.5 text-xs text-muted-foreground"
					role="note"
				>
					<AlertTriangle className="size-3.5 shrink-0" />
					<span>
						{disabledReason ??
							t({
								message:
									"This host does not support catalog staging yet. Update the host to add providers this way. Your existing agents still work.",
							})}
					</span>
				</p>
			) : null}

			<form
				className="mt-3"
				onSubmit={(event) => {
					event.preventDefault();
					void handleInspect();
				}}
			>
				<Label htmlFor="provider-catalog-url" className="text-xs font-medium">
					<Trans>Signed catalog address (HTTPS)</Trans>
				</Label>
				<div className="mt-1.5 flex gap-2">
					<Input
						id="provider-catalog-url"
						type="url"
						inputMode="url"
						autoComplete="off"
						spellCheck={false}
						placeholder="https://example.com/catalog.json"
						value={url}
						disabled={formDisabled || isInspecting}
						aria-invalid={urlError !== null}
						aria-describedby="provider-catalog-url-hint provider-catalog-url-error"
						onChange={(event) => {
							setUrl(event.target.value);
							setUrlError(null);
							setPreview(null);
							setPreviewError(null);
							setStageError(null);
						}}
					/>
					<Button
						type="submit"
						size="sm"
						disabled={formDisabled || isInspecting}
						className="shrink-0 gap-1.5"
					>
						<Search className="size-3.5" />
						{isInspecting ? (
							<Trans>Inspecting...</Trans>
						) : (
							<Trans>Inspect catalog</Trans>
						)}
					</Button>
				</div>
				<p
					id="provider-catalog-url-hint"
					className="mt-1 text-xs text-muted-foreground"
				>
					<Trans>
						The host checks the catalog signature before it shows any entries.
						An untrusted publisher is rejected and is never trusted from this
						screen.
					</Trans>
				</p>
				{urlErrorText ? (
					<p
						id="provider-catalog-url-error"
						className="mt-1 text-xs text-destructive"
						role="alert"
					>
						{urlErrorText}
					</p>
				) : (
					<span id="provider-catalog-url-error" className="hidden" />
				)}
			</form>

			{previewError ? (
				<div
					className="mt-3 flex gap-2 rounded-md bg-destructive/10 p-3 text-xs text-destructive"
					role="alert"
				>
					<AlertTriangle className="size-4 shrink-0" />
					<div>
						<p className="font-medium">
							<Trans>This catalog was not accepted</Trans>
						</p>
						<p className="mt-0.5">{previewError}</p>
						<p className="mt-1">
							<Trans>
								Nothing was staged, and this publisher was not trusted.
							</Trans>
						</p>
					</div>
				</div>
			) : null}

			{preview ? (
				<div className="mt-4" aria-live="polite">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
						<p>
							<Trans>Verified publisher:</Trans>{" "}
							<span className="font-medium">{preview.publisher}</span>
						</p>
						<p className="text-muted-foreground">
							<Trans>Catalog expires:</Trans> {preview.expiresAt}
						</p>
					</div>
					{expired ? (
						<p
							className="mt-2 flex gap-2 rounded-md bg-destructive/10 p-2.5 text-xs text-destructive"
							role="alert"
						>
							<AlertTriangle className="size-3.5 shrink-0" />
							<Trans>
								This catalog has expired, so its versions cannot be staged.
								Inspect a current catalog instead.
							</Trans>
						</p>
					) : null}
					{stageError ? (
						<p
							className="mt-2 flex gap-2 rounded-md bg-destructive/10 p-2.5 text-xs text-destructive"
							role="alert"
						>
							<AlertTriangle className="size-3.5 shrink-0" />
							<span>{stageError}</span>
						</p>
					) : null}
					{preview.entries.length === 0 ? (
						<p className="mt-3 text-xs text-muted-foreground">
							<Trans>
								This verified catalog has no provider versions to stage.
							</Trans>
						</p>
					) : (
						<ul className="mt-3 space-y-2">
							{preview.entries.map((entry) => {
								const isStaged = stagedDigests.has(entry.digest);
								return (
									<li
										key={`${entry.id}:${entry.digest}`}
										className="flex flex-wrap items-center gap-3 rounded-md border p-3"
									>
										<div className="min-w-0 flex-1">
											<p className="text-sm font-medium">
												{entry.label ?? entry.id}{" "}
												<span className="font-normal text-muted-foreground">
													{t({ message: "version" })} {entry.version}
												</span>
											</p>
											{entry.description ? (
												<p className="mt-0.5 text-xs text-muted-foreground">
													{entry.description}
												</p>
											) : null}
											<p
												className="mt-1 truncate font-mono text-xs text-muted-foreground"
												title={entry.digest}
											>
												{entry.digest}
											</p>
										</div>
										{isStaged ? (
											<p className="text-xs font-medium text-success">
												<Trans>
													Staged on this host. It is not active yet, so find it
													below and approve its access to install it.
												</Trans>
											</p>
										) : (
											<Button
												type="button"
												size="sm"
												variant="outline"
												disabled={
													formDisabled || expired || stagingDigest !== null
												}
												aria-label={t({
													message: `Stage ${entry.label ?? entry.id} version ${entry.version}`,
												})}
												onClick={() => void handleStage(entry)}
												className="shrink-0 gap-1.5"
											>
												<Download className="size-3.5" />
												{stagingDigest === entry.digest ? (
													<Trans>Staging...</Trans>
												) : (
													<Trans>Stage this version</Trans>
												)}
											</Button>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</div>
			) : null}
		</section>
	);
}
