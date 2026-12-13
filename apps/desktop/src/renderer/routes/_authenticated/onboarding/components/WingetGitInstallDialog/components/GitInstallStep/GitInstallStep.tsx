import { Trans } from "@lingui/react/macro";
import { electronTrpc } from "renderer/lib/electron-trpc";
import {
	ToolInstallProgress,
	useToolInstallState,
} from "renderer/routes/_authenticated/components/ToolInstallProgress";

const GIT_DOWNLOAD_URL = "https://git-scm.com/downloads";

interface GitInstallStepProps {
	onInstalled: () => void;
	onCancelled: () => void;
	onRetry: () => void;
}

export function GitInstallStep({
	onInstalled,
	onCancelled,
	onRetry,
}: GitInstallStepProps) {
	const utils = electronTrpc.useUtils();
	const install = useToolInstallState({
		onInstalled: () => {
			void utils.system.detectGit.invalidate();
			onInstalled();
		},
		onCancelled,
	});
	const cancel = electronTrpc.system.cancelGitInstall.useMutation();
	electronTrpc.system.installGit.useSubscription(undefined, {
		onData: install.onData,
		onError: install.onError,
	});

	return (
		<ToolInstallProgress
			state={install.state}
			name="Git"
			vendor="Git"
			manualInstall={{
				label: <Trans>Get Git</Trans>,
				url: GIT_DOWNLOAD_URL,
			}}
			onRetry={onRetry}
			onCheckAgain={async () => {
				await utils.system.detectGit.invalidate();
				const status = await utils.system.detectGit.fetch().catch(() => null);
				if (!status?.installed) return false;
				onInstalled();
				return true;
			}}
			onCancel={() => cancel.mutate()}
		/>
	);
}
