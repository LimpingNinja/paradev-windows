import { Trans, useLingui } from "@lingui/react/macro";
import type { HostAgentConfig } from "@superset/host-service/settings";
import { errorMessage } from "@superset/i18n/errors";
import { AGENT_TYPES } from "@superset/shared/agent-command";
import type { PromptTransport } from "@superset/shared/agent-prompt-launch";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { isCloudAgentId } from "@superset/shared/cloud-agent-launch";
import { FEATURE_FLAGS } from "@superset/shared/constants";
import { getPresetById } from "@superset/shared/host-agent-presets";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@superset/ui/alert-dialog";
import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { toast } from "@superset/ui/sonner";
import { Switch } from "@superset/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@superset/ui/tooltip";
import { useMutation } from "@tanstack/react-query";
import { Info, RotateCcw, Trash2 } from "lucide-react";
import { useFeatureFlagEnabled } from "posthog-js/react";
import { useEffect, useState } from "react";
import {
	getAgentCommandText,
	isAgentCommandPatchChanged,
	parseAgentCommandText,
} from "renderer/lib/agent-launch-command";
import { joinArgs, parseArgs } from "renderer/lib/argv";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { getHostServiceClientByUrl } from "renderer/lib/host-service-client";
import { getHostServiceUnavailableMessage } from "renderer/lib/host-service-unavailable";
import { AgentAccounts } from "renderer/routes/_authenticated/components/AgentAccounts";
import { isCodingAgentId } from "renderer/routes/_authenticated/components/CodingAgentSetup";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import {
	type ProviderSnapshotState,
	resolveAgentDetail,
} from "../../utils/providerForConfig";
import {
	AgentDetailHeader,
	AgentLaunchFields,
	Section,
} from "../AgentFormControls";
import { AgentIconPicker } from "../AgentIconPicker";
import { AgentInstallRow } from "./components/AgentInstallRow";
import { CliAgentDetails } from "./components/CliAgentDetails";

interface AgentDetailProps {
	config: HostAgentConfig;
	description: string;
	onChanged: (updated: HostAgentConfig) => void;
	onDeleted: () => void;
	provider?: ProviderDescriptor | null;
	providers?: readonly ProviderDescriptor[];
	providerSnapshotState?: ProviderSnapshotState;
	onOpenMarketplace?: () => void;
}

export function AgentDetail({
	config,
	description,
	onChanged,
	onDeleted,
	provider,
	providers,
	providerSnapshotState = "unknown",
	onOpenMarketplace,
}: AgentDetailProps) {
	const { t } = useLingui();
	const hostService = useLocalHostService();
	const { activeHostUrl } = hostService;
	const isCustom = config.presetId === "custom";
	const hasBundledDefault = getPresetById(config.presetId) !== undefined;
	const resolution = resolveAgentDetail(
		config,
		providers ?? (provider ? [provider] : []),
		providerSnapshotState,
		{ hasBundledDefault, isCustom },
	);
	const detailProvider = resolution.provider;
	const stagedProvider = resolution.catalogProvider ?? detailProvider;
	const isHooksSetupTarget = (AGENT_TYPES as readonly string[]).includes(
		config.presetId,
	);
	const cloudEnabled =
		useFeatureFlagEnabled(FEATURE_FLAGS.CLOUD_WORKSPACES) === true;
	const accountAgent =
		config.presetId === "claude" || config.presetId === "codex"
			? config.presetId
			: config.presetId === "agy" &&
					cloudEnabled &&
					isCloudAgentId(config.presetId)
				? config.presetId
				: null;

	const electronUtils = electronTrpc.useUtils();
	const disabledHooksQuery =
		electronTrpc.settings.getAgentHooksDisabled.useQuery(undefined, {
			enabled: isHooksSetupTarget,
		});
	const hooksEnabled = !disabledHooksQuery.data?.includes(config.presetId);
	const setHooksEnabledMutation =
		electronTrpc.settings.setAgentHooksEnabled.useMutation({
			onSettled: () => {
				void electronUtils.settings.getAgentHooksDisabled.invalidate();
			},
			onError: (err) =>
				toast.error(
					errorMessage(
						err,
						t({
							message: "Failed to update hooks",
						}),
					),
				),
		});

	const [label, setLabel] = useState(config.label);
	const [commandText, setCommandText] = useState(getAgentCommandText(config));
	const [promptArgsText, setPromptArgsText] = useState(
		joinArgs(config.promptArgs),
	);
	const [resumeArgsText, setResumeArgsText] = useState(
		joinArgs(config.resumeArgs ?? []),
	);
	const [forkArgsText, setForkArgsText] = useState(
		joinArgs(config.forkArgs ?? []),
	);
	const [promptTransport, setPromptTransport] = useState<PromptTransport>(
		config.promptTransport,
	);

	useEffect(() => {
		setLabel(config.label);
		setCommandText(
			getAgentCommandText({
				command: config.command,
				args: config.args,
				env: config.env,
			}),
		);
		setPromptArgsText(joinArgs(config.promptArgs));
		setResumeArgsText(joinArgs(config.resumeArgs ?? []));
		setForkArgsText(joinArgs(config.forkArgs ?? []));
		setPromptTransport(config.promptTransport);
	}, [
		config.label,
		config.command,
		config.args,
		config.env,
		config.promptArgs,
		config.resumeArgs,
		config.forkArgs,
		config.promptTransport,
	]);

	const updateMutation = useMutation({
		mutationFn: (
			patch: Parameters<
				ReturnType<
					typeof getHostServiceClientByUrl
				>["settings"]["agentConfigs"]["update"]["mutate"]
			>[0]["patch"],
		) => {
			if (!activeHostUrl) {
				throw new Error(
					getHostServiceUnavailableMessage(hostService, {
						action: "saveAgent",
					}),
				);
			}
			return getHostServiceClientByUrl(
				activeHostUrl,
			).settings.agentConfigs.update.mutate({ id: config.id, patch });
		},
		onSuccess: (updated) => onChanged(updated),
		onError: (err) =>
			toast.error(
				errorMessage(
					err,
					t({
						message: "Failed to save",
					}),
				),
			),
	});

	const removeMutation = useMutation({
		mutationFn: () => {
			if (!activeHostUrl) {
				throw new Error(
					getHostServiceUnavailableMessage(hostService, {
						action: "removeAgent",
					}),
				);
			}
			return getHostServiceClientByUrl(
				activeHostUrl,
			).settings.agentConfigs.remove.mutate({ id: config.id });
		},
		onSuccess: () => onDeleted(),
		onError: (err) =>
			toast.error(
				errorMessage(
					err,
					t({
						message: "Failed to remove",
					}),
				),
			),
	});

	const restoreDefaultMutation = useMutation({
		mutationFn: () => {
			if (!activeHostUrl) {
				throw new Error(
					getHostServiceUnavailableMessage(hostService, {
						action: "restoreAgentDefaults",
					}),
				);
			}
			return getHostServiceClientByUrl(
				activeHostUrl,
			).settings.agentConfigs.restoreDefault.mutate({ id: config.id });
		},
		onSuccess: (updated) => {
			onChanged(updated);
			const updatedLabel = updated.label;
			toast.success(
				t({
					message: `${updatedLabel} restored to defaults`,
				}),
			);
		},
		onError: (err) =>
			toast.error(
				errorMessage(
					err,
					t({
						message: "Failed to restore defaults",
					}),
				),
			),
	});

	const handleLabelBlur = () => {
		if (label !== config.label && label.trim().length > 0) {
			updateMutation.mutate({ label });
		}
	};

	const handleCommandBlur = () => {
		const patch = parseAgentCommandText(commandText);
		const { command } = patch;
		if (command.length === 0) {
			toast.error(
				t({
					message: "Command cannot be empty",
				}),
			);
			setCommandText(getAgentCommandText(config));
			return;
		}
		if (isAgentCommandPatchChanged(config, patch)) {
			updateMutation.mutate(patch);
		}
	};

	const handlePromptArgsBlur = () => {
		const args = parseArgs(promptArgsText);
		const changed =
			args.length !== config.promptArgs.length ||
			args.some((arg, i) => arg !== config.promptArgs[i]);
		if (changed) updateMutation.mutate({ promptArgs: args });
	};

	const handleResumeArgsBlur = () => {
		const args = parseArgs(resumeArgsText);
		const changed =
			args.length !== (config.resumeArgs ?? []).length ||
			args.some((arg, i) => arg !== (config.resumeArgs ?? [])[i]);
		if (changed) updateMutation.mutate({ resumeArgs: args });
	};

	const handleForkArgsBlur = () => {
		const args = parseArgs(forkArgsText);
		const changed =
			args.length !== (config.forkArgs ?? []).length ||
			args.some((arg, i) => arg !== (config.forkArgs ?? [])[i]);
		if (changed) updateMutation.mutate({ forkArgs: args });
	};

	const handleTransportChange = (next: PromptTransport) => {
		if (next === promptTransport) return;
		const prev = promptTransport;
		setPromptTransport(next);
		updateMutation.mutate(
			{ promptTransport: next },
			{ onError: () => setPromptTransport(prev) },
		);
	};

	const marketplaceButton = onOpenMarketplace ? (
		<Button
			size="sm"
			variant="outline"
			className="mt-2"
			onClick={onOpenMarketplace}
		>
			<Trans>Open Chat Agent Marketplace</Trans>
		</Button>
	) : null;

	const providerBanner = (() => {
		switch (resolution.kind) {
			case "ready":
			case "disabled":
			case "unavailable":
			case "incompatible":
			case "signed-out":
				if (!detailProvider) return null;
				return (
					<div className="rounded-md border p-3 text-xs">
						<p className="font-medium">
							{detailProvider.label} · {detailProvider.publisher} ·{" "}
							{t({ message: "version" })} {detailProvider.version}
						</p>
						<p className="mt-1 text-muted-foreground">
							{resolution.kind === "disabled" ? (
								<Trans>
									This provider is disabled on this host. Existing chats stay
									readable, but new chats cannot start with it until you enable
									it in the Chat Agent Marketplace.
								</Trans>
							) : resolution.kind === "ready" ? (
								<Trans>
									This provider is installed and ready on this host.
								</Trans>
							) : resolution.kind === "signed-out" ? (
								<Trans>This provider needs sign-in on this host.</Trans>
							) : resolution.kind === "incompatible" ? (
								<Trans>
									This provider is not compatible with this host. You can still
									edit this profile and read existing chats.
								</Trans>
							) : (
								<Trans>
									This provider is not available on this host. You can still
									edit this profile and read existing chats.
								</Trans>
							)}
						</p>
						{detailProvider.detail ? (
							<p className="mt-1 text-muted-foreground">
								{detailProvider.detail}
							</p>
						) : null}
						{resolution.kind === "signed-out" &&
						detailProvider.signInCommand ? (
							<p className="mt-1 text-muted-foreground">
								<Trans>To sign in, run this on the host:</Trans>{" "}
								<code>{detailProvider.signInCommand}</code>
							</p>
						) : null}
						{marketplaceButton}
					</div>
				);
			case "staged":
				return (
					<div className="rounded-md border p-3 text-xs">
						<p className="font-medium">
							<Trans>Staged, not installed yet</Trans>
						</p>
						<p className="mt-1 text-muted-foreground">
							{stagedProvider ? (
								<Trans>
									{stagedProvider.label} is staged on this host but does not
									run yet. Approve it in the Chat Agent Marketplace to install
									it. Its quota, model and permission details appear here
									after install.
								</Trans>
							) : (
								<Trans>
									This provider is staged on this host but does not run yet.
									Approve it in the Chat Agent Marketplace to install it.
								</Trans>
							)}
						</p>
						{marketplaceButton}
					</div>
				);
			case "missing":
				return (
					<div className="rounded-md border p-3 text-xs">
						<p className="font-medium">
							<Trans>Provider not installed on this host</Trans>
						</p>
						<p className="mt-1 text-muted-foreground">
							<Trans>
								The chat provider for this agent is not installed on this
								host, so its quota, model and permission details are not
								shown. This profile and its existing chats stay here, and you
								can still edit its launch settings.
							</Trans>
						</p>
						{marketplaceButton}
					</div>
				);
			case "terminal-only":
				return (
					<div className="rounded-md border p-3 text-xs">
						<p className="font-medium">
							<Trans>Terminal agent</Trans>
						</p>
						<p className="mt-1 text-muted-foreground">
							<Trans>
								This agent runs in the terminal on this host. It has no chat
								provider here, so quota, model and permission details are not
								available.
							</Trans>
						</p>
						{marketplaceButton}
					</div>
				);
			case "profile-only":
				return (
					<div className="rounded-md border p-3 text-xs">
						<p className="font-medium">
							<Trans>Installed or custom provider profile</Trans>
						</p>
						<p className="mt-1 text-muted-foreground">
							<Trans>
								Paradev does not ship this agent, so there is no bundled
								default for it. This host stores this profile, and you can
								edit its launch settings here.
							</Trans>
						</p>
						{marketplaceButton}
					</div>
				);
			default:
				return null;
		}
	})();

	return (
		<div className="p-6 max-w-3xl w-full mx-auto">
			<AgentDetailHeader
				iconId={config.iconId}
				presetId={config.presetId}
				title={config.label}
				subtitle={description}
			/>

			<div className="space-y-6">
				{providerBanner}
				{resolution.showDetails && config.presetId && (
					<CliAgentDetails
						key={config.id}
						hostUrl={activeHostUrl}
						agentId={config.id}
						presetId={config.presetId}
						command={config.command}
						provider={detailProvider}
						quotaAgent={resolution.quotaAgent}
						quotaAliases={resolution.quotaAliases}
						showQuota={resolution.showQuota}
						showModels={resolution.showModels}
						probe={resolution.probe}
					/>
				)}
				{isCodingAgentId(config.presetId) && (
					<Section title={t({ message: "Installation" })}>
						<AgentInstallRow agent={config.presetId} />
					</Section>
				)}
				{accountAgent ? (
					<AgentAccounts agent={accountAgent} cloudEnabled={cloudEnabled} />
				) : cloudEnabled && !isCustom && !isCloudAgentId(config.presetId) ? (
					<p className="text-xs text-muted-foreground">
						<Trans>Cloud workspaces don't include {config.label} yet.</Trans>
					</p>
				) : null}
				<Section
					title={t({
						message: "Label",
					})}
				>
					<Input
						id={`label-${config.id}`}
						value={label}
						onChange={(e) => setLabel(e.target.value)}
						onBlur={handleLabelBlur}
					/>
				</Section>

				{isCustom ? (
					<Section
						title={t({
							message: "Icon",
						})}
					>
						<AgentIconPicker
							value={config.iconId}
							onChange={(iconId) => updateMutation.mutate({ iconId })}
							disabled={updateMutation.isPending}
						/>
					</Section>
				) : null}

				<AgentLaunchFields
					idPrefix={config.id}
					commandText={commandText}
					onCommandTextChange={setCommandText}
					onCommandBlur={handleCommandBlur}
					promptArgsText={promptArgsText}
					onPromptArgsTextChange={setPromptArgsText}
					onPromptArgsBlur={handlePromptArgsBlur}
					resumeArgsText={resumeArgsText}
					onResumeArgsTextChange={setResumeArgsText}
					onResumeArgsBlur={handleResumeArgsBlur}
					forkArgsText={forkArgsText}
					onForkArgsTextChange={setForkArgsText}
					onForkArgsBlur={handleForkArgsBlur}
					promptTransport={promptTransport}
					onPromptTransportChange={handleTransportChange}
				/>

				{isHooksSetupTarget ? (
					<div className="pt-2">
						<div className="flex items-center justify-between gap-8">
							<div className="min-w-0 flex-1">
								<div className="flex items-center gap-1.5">
									<div className="text-sm font-medium">
										<Trans>Paradev hooks</Trans>
									</div>
									<Tooltip>
										<TooltipTrigger asChild>
											<Info className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
										</TooltipTrigger>
										<TooltipContent side="top" className="max-w-[320px]">
											<Trans>
												Registers lifecycle hooks in this agent's global config
												so Paradev can show status and send notifications.
												Turning this off removes Paradev's entries everywhere.
												Status and notifications stop for this agent, including
												inside Paradev.
											</Trans>
										</TooltipContent>
									</Tooltip>
								</div>
								<p className="text-sm text-muted-foreground mt-0.5">
									<Trans>
										Show status and send notifications for this agent.
									</Trans>
								</p>
							</div>
							<Switch
								aria-label={t({
									message: "Paradev hooks",
								})}
								checked={hooksEnabled}
								onCheckedChange={(enabled) =>
									setHooksEnabledMutation.mutate({
										agentId: config.presetId,
										enabled,
									})
								}
								disabled={
									disabledHooksQuery.isLoading ||
									setHooksEnabledMutation.isPending
								}
								className="shrink-0"
							/>
						</div>
					</div>
				) : null}

				{hasBundledDefault ? (
					<div className="pt-2">
						<div className="flex items-center justify-between gap-8">
							<div className="min-w-0 flex-1">
								<div className="text-sm font-medium">
									<Trans>Restore default</Trans>
								</div>
								<p className="text-sm text-muted-foreground mt-0.5">
									<Trans>
										Replace this agent's launch settings with the current
										bundled configuration.
									</Trans>
								</p>
							</div>
							<AlertDialog>
								<AlertDialogTrigger asChild>
									<Button
										variant="outline"
										size="sm"
										disabled={restoreDefaultMutation.isPending}
										className="shrink-0 gap-1.5"
									>
										<RotateCcw className="size-3.5" />
										<Trans>Restore</Trans>
									</Button>
								</AlertDialogTrigger>
								<AlertDialogContent>
									<AlertDialogHeader>
										<AlertDialogTitle>
											<Trans>Restore {config.label} to defaults?</Trans>
										</AlertDialogTitle>
										<AlertDialogDescription>
											<Trans>
												This replaces its label, command, arguments, prompt and
												resume settings, environment variables, and icon with
												the current bundled configuration.
											</Trans>
										</AlertDialogDescription>
									</AlertDialogHeader>
									<AlertDialogFooter>
										<AlertDialogCancel>
											<Trans>Cancel</Trans>
										</AlertDialogCancel>
										<AlertDialogAction
											onClick={() => restoreDefaultMutation.mutate()}
										>
											<Trans>Restore defaults</Trans>
										</AlertDialogAction>
									</AlertDialogFooter>
								</AlertDialogContent>
							</AlertDialog>
						</div>
					</div>
				) : null}

				<div className={hasBundledDefault ? "pt-6" : "pt-2"}>
					<div className="flex items-center justify-between gap-8">
						<div className="min-w-0 flex-1">
							<div className="text-sm font-medium">
								<Trans>Delete agent</Trans>
							</div>
							<p className="text-sm text-muted-foreground mt-0.5">
								<Trans>Removes this agent from this device only.</Trans>
							</p>
						</div>
						<Button
							variant="destructive"
							size="sm"
							onClick={() => removeMutation.mutate()}
							disabled={removeMutation.isPending}
							className="shrink-0 gap-1.5"
						>
							<Trash2 className="size-3.5" />
							<Trans>Delete</Trans>
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
