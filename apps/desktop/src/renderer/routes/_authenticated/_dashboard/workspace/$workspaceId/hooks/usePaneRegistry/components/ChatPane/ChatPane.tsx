import type { RendererContext, WorkspaceStore } from "@superset/panes";
import { useCallback, useMemo, useRef, useState } from "react";
import { LinkHoverHint } from "renderer/lib/clickPolicy";
import type { OpenReviewDiff } from "renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/hooks/useReviewCommentNavigation";
import { useRightPaneLinkTarget } from "renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/providers/RightPaneLinkTargetProvider";
import type {
	ChatPaneData,
	OpenFile,
	PaneViewerData,
} from "renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/types";
import { openFilePathsIn } from "renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/utils/openFilePathsIn";
import {
	attachCloudLaunch,
	isCloudLaunchHeld,
	releaseCloudLaunch,
} from "renderer/stores/workspace-creates/pendingCloudLaunch";
import type { StoreApi } from "zustand/vanilla";
import { focusChatSession } from "../../../../utils/focusChatSession";
import { focusLinkedParent as focusOpenChat } from "../../../../utils/focusLinkedParent";
import {
	type LinkedSubagent,
	linkedPresetId,
} from "../../components/ChatSession/utils/linkedSubagents";
import { useLinkClickHint } from "../../hooks/useLinkClickHint";
import { chatDraftKey } from "../../utils/chatDraftKey";
import { openChatHistory } from "../../utils/chatHistoryOpen";
import { forkedChatPaneData } from "../../utils/forkedChatPaneData";
import { hasComposerDraft } from "../ChatSession/components/Composer/hooks/useComposerDraft";
import type { OpenDiff } from "../ChatSession/providers/ChatPaneActionsProvider";
import { AcpChatPane } from "./components/AcpChatPane";
import { AgentChatPane } from "./components/AgentChatPane";
import { LinkedChatView } from "./components/LinkedChatView";
import { LinkedParentBreadcrumb } from "./components/LinkedParentBreadcrumb";
import { useOpenChatLink } from "./hooks/useOpenChatLink";
import { useOpenChatPage } from "./hooks/useOpenChatPage";
import {
	pendingChatPrompts,
	prependChatPrompts,
} from "./utils/pendingChatPrompts";
import { restartedChatPaneData } from "./utils/restartedChatPaneData";
import { sessionInfoPaneData } from "./utils/sessionInfoPaneData";

export function ChatPane({
	ctx,
	onOpenDiff,
	onOpenFile,
	onRevealPath,
	workspaceId,
	linkedStores,
}: {
	ctx: RendererContext<PaneViewerData>;
	workspaceId: string;
	onOpenDiff: OpenReviewDiff;
	onOpenFile: OpenFile;
	onRevealPath: (path: string, options?: { isDirectory?: boolean }) => void;
	/** Pane stores beside this one, where the parent or child chat may already be open. */
	linkedStores?: readonly StoreApi<WorkspaceStore<PaneViewerData>>[];
}) {
	const data = ctx.pane.data as ChatPaneData;
	const openPage = useOpenChatPage(ctx.store);
	const { hint, showHint } = useLinkClickHint();
	const openLink = useOpenChatLink({
		store: ctx.store,
		workspaceId,
		onOpenFile,
		onRevealPath,
		showHint,
	});
	const rightPane = useRightPaneLinkTarget();
	const fileViewerStore = rightPane?.store ?? ctx.store;
	const getOpenFilePaths = useCallback(
		() => new Set(openFilePathsIn(fileViewerStore.getState())),
		[fileViewerStore],
	);
	const latest = useRef(data);
	latest.current = data;
	const paneId = ctx.pane.id;
	const onOpenHistory = useCallback(() => openChatHistory(paneId), [paneId]);
	const openDiff = useCallback<OpenDiff>(
		(filter, path) =>
			onOpenDiff(path ?? "", false, undefined, undefined, undefined, filter),
		[onOpenDiff],
	);
	const agentId = data.agent?.id;
	const agentConfigId = data.agent?.configId;
	const agentHarness = data.agent?.harness;
	const store = ctx.store;
	const onNewChat = useCallback(
		(label: string | undefined) => {
			if (!agentId) return;
			store.getState().addTab({
				panes: [
					{
						kind: "chat-v3",
						data: {
							terminalId: crypto.randomUUID(),
							sessionId: null,
							agent: {
								id: agentId,
								...(agentConfigId ? { configId: agentConfigId } : {}),
								...(agentHarness ? { harness: agentHarness } : {}),
							},
							...(label ? { chatTitle: label } : {}),
						} satisfies ChatPaneData,
					},
				],
			});
		},
		[agentId, agentConfigId, agentHarness, store],
	);
	const [path, setPath] = useState<LinkedSubagent[]>([]);
	const inspecting =
		path[0]?.parentSessionId === data.sessionId ? path.at(-1) : undefined;
	const parentTitle = inspecting?.title ?? data.chatTitle ?? "";
	const parentPresetId = inspecting ? linkedPresetId(inspecting) : agentId;
	const parentConfigId = inspecting ? inspecting.agentConfigId : agentConfigId;
	const paneStores = useMemo(
		() => [store, ...(linkedStores ?? [])],
		[store, linkedStores],
	);
	const onOpenLinkedSubagent = useCallback(
		(child: LinkedSubagent) => {
			if (focusOpenChat(paneStores, child.childSessionId)) return;
			setPath((current) =>
				child.parentSessionId === data.sessionId
					? [child]
					: [...current, child],
			);
		},
		[data.sessionId, paneStores],
	);
	const onOpenLinkedSubagentTab = useCallback(
		(child: LinkedSubagent, detached = false) => {
			focusChatSession({
				store,
				linkedStores,
				session: {
					sessionId: child.childSessionId,
					// `agent` may be a config UUID; only the preset names the pane.
					presetId: linkedPresetId(child),
					...(child.agentConfigId
						? { agentConfigId: child.agentConfigId }
						: {}),
					title: child.title || undefined,
					linkedParent: detached
						? undefined
						: {
								sessionId: child.parentSessionId,
								title: parentTitle,
								itemId: child.parentItemId,
								...(parentPresetId ? { presetId: parentPresetId } : {}),
								...(parentConfigId ? { agentConfigId: parentConfigId } : {}),
							},
				},
			});
		},
		[store, linkedStores, parentTitle, parentPresetId, parentConfigId],
	);
	const linkedParent = data.linkedParent;
	const onOpenLinkedParent = useCallback(() => {
		if (!linkedParent) return;
		if (focusOpenChat(paneStores, linkedParent.sessionId)) return;
		focusChatSession({
			store,
			linkedStores,
			session: {
				sessionId: linkedParent.sessionId,
				presetId: linkedParent.presetId ?? parentPresetId ?? "",
				...((linkedParent.agentConfigId ?? parentConfigId)
					? {
							agentConfigId: linkedParent.agentConfigId ?? parentConfigId,
						}
					: {}),
				title: linkedParent.title || undefined,
			},
		});
	}, [
		linkedParent,
		paneStores,
		store,
		linkedStores,
		parentPresetId,
		parentConfigId,
	]);
	const breadcrumb = linkedParent ? (
		<LinkedParentBreadcrumb
			childTitle={data.chatTitle ?? ""}
			onBack={onOpenLinkedParent}
			parentTitle={linkedParent.title}
		/>
	) : null;
	const { pendingPrompt, pendingAttachments, queuedPrompts } = data;
	const pendingPrompts = useMemo(
		() =>
			pendingChatPrompts({ pendingPrompt, pendingAttachments, queuedPrompts }),
		[pendingPrompt, pendingAttachments, queuedPrompts],
	);

	const clearPendingPrompts = () => {
		const {
			pendingPrompt: _sent,
			pendingAttachments: _attached,
			queuedPrompts: _queued,
			...rest
		} = latest.current;
		latest.current = rest;
		ctx.actions.updateData(rest);
	};

	const clearLaunchPrompt = useCallback(() => {
		const {
			launchPrompt: _delivered,
			launchSessionId: _launched,
			...rest
		} = latest.current;
		latest.current = rest;
		ctx.actions.updateData(rest);
	}, [ctx.actions]);

	if (data.agentSession) {
		return (
			<>
				<AgentChatPane
					agentSessionId={data.agentSession.id}
					agentName={data.agentSession.agentName}
					workspaceId={workspaceId}
					isActive={ctx.isActive}
					pendingPrompts={pendingPrompts}
					onPendingPromptsSent={clearPendingPrompts}
					onOpenFile={onOpenFile}
					onOpenPage={openPage}
					onOpenLink={openLink}
					getOpenFilePaths={getOpenFilePaths}
					onOpenHistory={onOpenHistory}
				/>
				<LinkHoverHint
					hoverLabel={null}
					hoverPosition={null}
					clickHint={hint}
				/>
			</>
		);
	}

	const parentPane = (
		<>
			{breadcrumb}
			<AcpChatPane
				key={`${data.draftId ?? data.terminalId}:${data.agent?.id}`}
				agent={data.agent}
				awaitingMove={data.awaitingMove}
				onMoveArrived={() => {
					const { awaitingMove: _arrived, ...rest } = latest.current;
					latest.current = rest;
					ctx.actions.updateData(rest);
				}}
				draftId={data.draftId}
				isActive={ctx.isActive && !inspecting}
				onPendingPromptsSent={clearPendingPrompts}
				onLaunchPromptDelivered={clearLaunchPrompt}
				onLaunchMoved={(sessionId) => {
					latest.current = {
						...latest.current,
						sessionId,
						launchSessionId: sessionId,
					};
					ctx.actions.updateData(latest.current);
				}}
				onLaunchedInTerminal={() => {
					if (
						pendingPrompts.length > 0 ||
						hasComposerDraft(chatDraftKey(data.draftId ?? data.terminalId))
					) {
						latest.current = releaseCloudLaunch(latest.current);
						ctx.actions.updateData(latest.current);
						return;
					}
					store
						.getState()
						.replaceState((state) =>
							attachCloudLaunch(state, paneId, data.terminalId),
						);
				}}
				onQueuePrompt={(content) => {
					latest.current = {
						...latest.current,
						queuedPrompts: [...(latest.current.queuedPrompts ?? []), content],
					};
					ctx.actions.updateData(latest.current);
				}}
				onRestoreQueuedPrompts={(prompts) => {
					latest.current = prependChatPrompts(latest.current, prompts);
					ctx.actions.updateData(latest.current);
				}}
				pendingPrompts={pendingPrompts}
				launching={isCloudLaunchHeld(data)}
				launchPrompt={data.launchPrompt}
				modelId={data.chatModelId}
				effortId={data.chatEffortId}
				modeId={data.chatModeId}
				onSessionInfo={(info) => {
					const next = sessionInfoPaneData(latest.current, info);
					if (!next) return;
					latest.current = next;
					ctx.actions.updateData(next);
				}}
				onSwitchAgent={({
					presetId,
					configId,
					harness,
					label,
					model,
					modeId,
					handoffPrompt,
				}) => {
					if (ctx.pane.titleOverride) {
						ctx.store.getState().setPaneTitleOverride({
							tabId: ctx.tab.id,
							paneId,
							titleOverride: undefined,
						});
					}
					ctx.actions.updateData(
						restartedChatPaneData(data, {
							agent: {
								id: presetId,
								...(configId ? { configId } : {}),
								...(harness ? { harness } : {}),
							},
							chatTitle: label,
							...(model ? { chatModelId: model.id } : {}),
							...(modeId ? { chatModeId: modeId } : {}),
							...(handoffPrompt ? { pendingPrompt: handoffPrompt } : {}),
						}),
					);
				}}
				onOpenAgentChat={({
					presetId,
					configId,
					harness,
					label,
					model,
					modeId,
					handoffPrompt,
				}) =>
					ctx.store.getState().addTab({
						panes: [
							{
								kind: "chat-v3",
								data: {
									terminalId: crypto.randomUUID(),
									sessionId: null,
									agent: {
										id: presetId,
										...(configId ? { configId } : {}),
										...(harness ? { harness } : {}),
									},
									chatTitle: label,
									...(model ? { chatModelId: model.id } : {}),
									...(modeId ? { chatModeId: modeId } : {}),
									...(handoffPrompt ? { pendingPrompt: handoffPrompt } : {}),
								} satisfies ChatPaneData,
							},
						],
					})
				}
				onOpenForkedChat={(fork) => {
					ctx.store.getState().addTab({
						panes: [
							{
								kind: "chat-v3",
								...(ctx.pane.titleOverride
									? { titleOverride: ctx.pane.titleOverride }
									: {}),
								data: forkedChatPaneData(latest.current, fork),
							},
						],
					});
				}}
				onRewound={(prompt) => {
					const { agent, chatModelId, chatEffortId, chatModeId } =
						latest.current;
					ctx.actions.updateData(
						restartedChatPaneData(latest.current, {
							...(agent
								? {
										agent: {
											id: agent.id,
											...(agent.configId ? { configId: agent.configId } : {}),
											...(agent.harness ? { harness: agent.harness } : {}),
										},
									}
								: {}),
							...(chatModelId ? { chatModelId } : {}),
							...(chatEffortId ? { chatEffortId } : {}),
							...(chatModeId ? { chatModeId } : {}),
							pendingPrompt: prompt,
						}),
					);
				}}
				onModeChange={(chatModeId) => {
					latest.current = { ...latest.current, chatModeId };
					ctx.actions.updateData(latest.current);
				}}
				onSessionCreated={(sessionId, pendingPrompt) => {
					const {
						launchPrompt: _launch,
						launchSessionId: _launched,
						...rest
					} = latest.current;
					latest.current = {
						...rest,
						sessionId,
						...(pendingPrompt ? { pendingPrompt } : {}),
					};
					ctx.actions.updateData(latest.current);
				}}
				onOpenDiff={openDiff}
				onOpenFile={onOpenFile}
				onOpenPage={openPage}
				onOpenLink={openLink}
				getOpenFilePaths={getOpenFilePaths}
				onOpenHistory={onOpenHistory}
				onNewChat={agentId ? onNewChat : undefined}
				onOpenLinkedSubagent={onOpenLinkedSubagent}
				onOpenLinkedSubagentTab={onOpenLinkedSubagentTab}
				sessionId={data.sessionId}
				terminalId={data.terminalId}
				workspaceId={workspaceId}
			/>
		</>
	);

	return (
		<>
			{inspecting && (
				<LinkedChatView
					key={inspecting.childSessionId}
					child={inspecting}
					parentTitle={path.at(-2)?.title ?? data.chatTitle ?? ""}
					onBack={() => setPath((current) => current.slice(0, -1))}
					workspaceId={workspaceId}
					isActive={ctx.isActive}
					openDiff={openDiff}
					openFile={onOpenFile}
					openPage={openPage}
					openLink={openLink}
					getOpenFilePaths={getOpenFilePaths}
					onOpenLinkedSubagent={onOpenLinkedSubagent}
					onOpenLinkedSubagentTab={onOpenLinkedSubagentTab}
				/>
			)}
			<div
				className={
					inspecting
						? "hidden"
						: linkedParent
							? "flex h-full min-h-0 w-full min-w-0 flex-col"
							: "contents"
				}
			>
				{parentPane}
			</div>
			<LinkHoverHint hoverLabel={null} hoverPosition={null} clickHint={hint} />
		</>
	);
}
