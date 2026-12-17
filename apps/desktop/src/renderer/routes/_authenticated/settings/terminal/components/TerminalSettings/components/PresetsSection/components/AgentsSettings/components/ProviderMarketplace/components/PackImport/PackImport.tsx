import { Trans, useLingui } from "@lingui/react/macro";
import type { ProviderManifest } from "@superset/shared/chat-providers";
import { isMissingProcedureError } from "@superset/shared/missing-procedure-error";
import { Button } from "@superset/ui/button";
import { Checkbox } from "@superset/ui/checkbox";
import { Input } from "@superset/ui/input";
import { Label } from "@superset/ui/label";
import { AlertTriangle, Download, FileUp } from "lucide-react";
import { useState } from "react";
import {
	ProviderAccessList,
	ProviderCapabilityBadges,
} from "../ProviderAccessInfo";
import {
	canStagePack,
	MAX_PACK_FILE_BYTES,
	type PackFileError,
	type PackTrust,
	validatePackFile,
} from "./utils/packFile";

export interface PackPreview {
	id: string;
	harness: string;
	label: string;
	description: string;
	version: string;
	publisher: string;
	binary: string;
	minVersion?: string;
	capabilities: ProviderManifest["capabilities"];
	access: ProviderManifest["access"];
	digest: string;
	sizeBytes: number;
	trust: PackTrust;
	trustDetail?: string;
}

export interface PackStageResult {
	id: string;
	digest: string;
}

interface PackImportProps {
	canManage: boolean;
	/** Set on hosts that cannot import packs; the form stays visible but disabled. */
	disabledReason?: string | null;
	onPreviewPack?: (input: { content: string }) => Promise<PackPreview>;
	onStagePack?: (input: {
		content: string;
		expectedDigest: string;
		trustUnsigned?: boolean;
	}) => Promise<PackStageResult>;
	onStaged?: (result: PackStageResult) => void;
}

function errorText(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

export function PackImport({
	canManage,
	disabledReason = null,
	onPreviewPack,
	onStagePack,
	onStaged,
}: PackImportProps) {
	const { t } = useLingui();
	const [fileError, setFileError] = useState<PackFileError | null>(null);
	const [content, setContent] = useState<string | null>(null);
	const [preview, setPreview] = useState<PackPreview | null>(null);
	const [previewError, setPreviewError] = useState<string | null>(null);
	const [stageError, setStageError] = useState<string | null>(null);
	const [trustConfirmed, setTrustConfirmed] = useState(false);
	const [isInspecting, setIsInspecting] = useState(false);
	const [isStaging, setIsStaging] = useState(false);
	const [isStaged, setIsStaged] = useState(false);
	const [isUnsupported, setIsUnsupported] = useState(false);

	const transportMissing = !onPreviewPack || !onStagePack;
	const formDisabled =
		!canManage || disabledReason !== null || transportMissing || isUnsupported;
	const stageAllowed = canStagePack(preview, trustConfirmed);

	const fileErrorText =
		fileError === "empty"
			? t({ message: "Choose a provider pack file." })
			: fileError === "extension"
				? t({
						message:
							"Choose a provider pack file whose name ends in .pack.json.",
					})
				: fileError === "too-large"
					? t({
							message: `This pack is larger than ${MAX_PACK_FILE_BYTES} bytes, so it cannot be imported here.`,
						})
					: null;

	const handleFile = async (file: File | null) => {
		setPreview(null);
		setContent(null);
		setTrustConfirmed(false);
		setIsStaged(false);
		setPreviewError(null);
		setStageError(null);
		const validation = validatePackFile(file);
		if (!validation.ok) {
			setFileError(validation.error);
			return;
		}
		setFileError(null);
		if (!file || !onPreviewPack) return;
		setIsInspecting(true);
		try {
			const text = await file.text();
			const result = await onPreviewPack({ content: text });
			setContent(text);
			setPreview(result);
		} catch (error) {
			if (isMissingProcedureError(error)) {
				setIsUnsupported(true);
			} else {
				setPreviewError(
					errorText(
						error,
						t({
							message:
								"This file could not be verified as a provider pack. Check the file and try again.",
						}),
					),
				);
			}
		} finally {
			setIsInspecting(false);
		}
	};

	const handleStage = async () => {
		if (!onStagePack || !preview || content === null || !stageAllowed) return;
		setStageError(null);
		setIsStaging(true);
		try {
			const result = await onStagePack({
				content,
				expectedDigest: preview.digest,
				trustUnsigned:
					preview.trust === "unsigned" ? trustConfirmed : undefined,
			});
			setIsStaged(true);
			onStaged?.(result);
		} catch (error) {
			if (isMissingProcedureError(error)) {
				setIsUnsupported(true);
			} else {
				setStageError(
					errorText(
						error,
						t({ message: "This pack could not be staged. Try again." }),
					),
				);
			}
		} finally {
			setIsStaging(false);
		}
	};

	return (
		<section
			aria-labelledby="pack-import-heading"
			className="mb-6 rounded-lg border p-4"
		>
			<h3 id="pack-import-heading" className="text-sm font-semibold">
				<Trans>Import provider package</Trans>
			</h3>
			<p className="mt-1 text-xs text-muted-foreground">
				<Trans>
					Choose a provider pack file from this computer. No network is needed.
					The host verifies the pack and shows exactly what it would stage, and
					you still approve its access before it can run.
				</Trans>
			</p>

			{!canManage ? (
				<p
					className="mt-3 rounded-md bg-muted p-2.5 text-xs text-muted-foreground"
					role="note"
				>
					<Trans>
						Only a local management user on this host can import a provider
						package. You can still view the providers below.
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
									"This host does not support importing provider packs yet. Update the host to add providers this way. Your existing agents still work.",
							})}
					</span>
				</p>
			) : null}

			<div className="mt-3">
				<Label htmlFor="provider-pack-file" className="text-xs font-medium">
					<Trans>Provider package file (.pack.json)</Trans>
				</Label>
				<Input
					id="provider-pack-file"
					type="file"
					accept=".pack.json,application/json"
					disabled={formDisabled || isInspecting || isStaging}
					aria-invalid={fileError !== null}
					aria-describedby="provider-pack-file-error"
					className="mt-1.5"
					onChange={(event) => {
						void handleFile(event.target.files?.[0] ?? null);
					}}
				/>
				{fileErrorText ? (
					<p
						id="provider-pack-file-error"
						className="mt-1 text-xs text-destructive"
						role="alert"
					>
						{fileErrorText}
					</p>
				) : (
					<span id="provider-pack-file-error" className="hidden" />
				)}
				{isInspecting ? (
					<p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
						<FileUp className="size-3.5" />
						<Trans>Verifying pack...</Trans>
					</p>
				) : null}
			</div>

			{previewError ? (
				<div
					className="mt-3 flex gap-2 rounded-md bg-destructive/10 p-3 text-xs text-destructive"
					role="alert"
				>
					<AlertTriangle className="size-4 shrink-0" />
					<div>
						<p className="font-medium">
							<Trans>This pack was not accepted</Trans>
						</p>
						<p className="mt-0.5">{previewError}</p>
						<p className="mt-1">
							<Trans>
								Nothing was staged, and its publisher was not trusted.
							</Trans>
						</p>
					</div>
				</div>
			) : null}

			{preview ? (
				<div className="mt-4 space-y-3" aria-live="polite">
					<div>
						<p className="text-sm font-medium">
							{preview.label}{" "}
							<span className="font-normal text-muted-foreground">
								{t({ message: "version" })} {preview.version}
							</span>
						</p>
						{preview.description ? (
							<p className="mt-0.5 text-xs text-muted-foreground">
								{preview.description}
							</p>
						) : null}
					</div>
					<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
						<dt className="text-muted-foreground">
							<Trans>Provider</Trans>
						</dt>
						<dd className="font-mono">{preview.id}</dd>
						<dt className="text-muted-foreground">
							<Trans>Publisher</Trans>
						</dt>
						<dd>{preview.publisher}</dd>
						<dt className="text-muted-foreground">
							<Trans>Vendor program</Trans>
						</dt>
						<dd>
							<span className="font-mono">{preview.binary}</span>
							{preview.minVersion
								? ` ${t({ message: `${preview.minVersion} or newer` })}`
								: ""}
						</dd>
						<dt className="text-muted-foreground">
							<Trans>Digest</Trans>
						</dt>
						<dd className="truncate font-mono" title={preview.digest}>
							{preview.digest}
						</dd>
					</dl>
					<div className="space-y-2">
						<h4 className="text-xs font-medium">
							<Trans>Access this provider declares</Trans>
						</h4>
						<ProviderAccessList access={preview.access} />
					</div>
					<div className="space-y-2">
						<h4 className="text-xs font-medium">
							<Trans>What it can do</Trans>
						</h4>
						<ProviderCapabilityBadges capabilities={preview.capabilities} />
					</div>

					{preview.trust === "trusted" ? (
						<p className="rounded-md bg-muted p-2.5 text-xs text-muted-foreground">
							<Trans>
								This pack is signed by a publisher key this host already trusts.
							</Trans>
						</p>
					) : preview.trust === "untrusted-signed" ? (
						<div
							className="flex gap-2 rounded-md bg-destructive/10 p-3 text-xs text-destructive"
							role="alert"
						>
							<AlertTriangle className="size-4 shrink-0" />
							<div>
								<p className="font-medium">
									<Trans>This publisher is not trusted on this host</Trans>
								</p>
								{preview.trustDetail ? (
									<p className="mt-0.5">{preview.trustDetail}</p>
								) : null}
								<p className="mt-1">
									<Trans>
										This screen never trusts a new publisher, so this pack
										cannot be staged here.
									</Trans>
								</p>
							</div>
						</div>
					) : (
						<div className="flex items-start gap-2 rounded-md border p-3">
							<Checkbox
								id="provider-pack-trust"
								checked={trustConfirmed}
								disabled={formDisabled || isStaging || isStaged}
								onCheckedChange={(value) => setTrustConfirmed(value === true)}
							/>
							<Label
								htmlFor="provider-pack-trust"
								className="text-xs leading-relaxed"
							>
								<Trans>
									This pack is not signed. I trust this publisher and understand
									that this provider will run code on this host with the access
									above.
								</Trans>
							</Label>
						</div>
					)}

					{stageError ? (
						<p
							className="flex gap-2 rounded-md bg-destructive/10 p-2.5 text-xs text-destructive"
							role="alert"
						>
							<AlertTriangle className="size-3.5 shrink-0" />
							<span>{stageError}</span>
						</p>
					) : null}

					{isStaged ? (
						<p className="text-xs font-medium text-success">
							<Trans>
								Staged on this host. It is not active yet, so find it below and
								approve its access to install it.
							</Trans>
						</p>
					) : (
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={formDisabled || isStaging || !stageAllowed}
							aria-label={t({
								message: `Stage ${preview.label} version ${preview.version}`,
							})}
							onClick={() => void handleStage()}
							className="gap-1.5"
						>
							<Download className="size-3.5" />
							{isStaging ? (
								<Trans>Staging...</Trans>
							) : (
								<Trans>Stage this pack</Trans>
							)}
						</Button>
					)}
				</div>
			) : null}
		</section>
	);
}
