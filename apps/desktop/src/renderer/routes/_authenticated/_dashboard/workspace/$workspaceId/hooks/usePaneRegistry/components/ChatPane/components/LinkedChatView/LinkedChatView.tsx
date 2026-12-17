import type { ComponentProps } from "react";
import { chatDraftKey } from "../../../../utils/chatDraftKey";
import { SessionView } from "../../../ChatSession/components/SessionView";
import { useSessionClient } from "../../../ChatSession/hooks/useSessionClient";
import {
	type LinkedSubagent,
	linkedPresetId,
} from "../../../ChatSession/utils/linkedSubagents";
import { useSandboxHostReady } from "../AcpChatPane/hooks/useSandboxHostReady";
import { LinkedParentBreadcrumb } from "../LinkedParentBreadcrumb";

type Props = Pick<
	ComponentProps<typeof SessionView>,
	| "workspaceId"
	| "isActive"
	| "openDiff"
	| "openFile"
	| "openPage"
	| "openLink"
	| "getOpenFilePaths"
	| "onOpenLinkedSubagent"
	| "onOpenLinkedSubagentTab"
> & {
	child: LinkedSubagent;
	parentTitle: string;
	onBack: () => void;
};

export function LinkedChatView({ child, parentTitle, onBack, ...view }: Props) {
	const { childSessionId } = child;
	const { client } = useSessionClient(childSessionId);
	const hostReady = useSandboxHostReady(view.workspaceId);
	return (
		<div className="flex h-full min-h-0 w-full min-w-0 flex-col">
			<LinkedParentBreadcrumb
				childTitle={child.title}
				onBack={onBack}
				parentTitle={parentTitle}
			/>
			{client && (
				<SessionView
					{...view}
					client={client}
					chatKey={childSessionId}
					onBackToParent={onBack}
					presetId={linkedPresetId(child)}
					draftKey={chatDraftKey(childSessionId)}
					hostReady={hostReady}
					pendingPrompts={[]}
					onPendingPromptsSent={() => {}}
				/>
			)}
		</div>
	);
}
