import { Trans, useLingui } from "@lingui/react/macro";
import { errorMessage } from "@superset/i18n/errors";
import { Button } from "@superset/ui/button";
import { toast } from "@superset/ui/sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Store } from "lucide-react";
import { useState } from "react";
import { V2_AGENT_CONFIGS_QUERY_KEY } from "renderer/hooks/useAgentConfigs";
import { useChatProviders } from "renderer/hooks/useChatProviders";
import { getHostServiceClientByUrl } from "renderer/lib/host-service-client";
import { getHostServiceUnavailableMessage } from "renderer/lib/host-service-unavailable";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import {
	type ProviderManageInput,
	ProviderMarketplace,
} from "renderer/routes/_authenticated/settings/terminal/components/TerminalSettings/components/PresetsSection/components/AgentsSettings/components/ProviderMarketplace";

export function ChatAgentMarketplace() {
	const { t } = useLingui();
	const hostService = useLocalHostService();
	const { activeHostUrl } = hostService;
	const [isOpen, setIsOpen] = useState(false);
	const chatProviders = useChatProviders(activeHostUrl);
	const queryClient = useQueryClient();

	const hostServiceUnavailableMessage = getHostServiceUnavailableMessage(
		hostService,
		{ action: "loadAgentSettings" },
	);

	const providerManageMutation = useMutation({
		mutationFn: (input: ProviderManageInput) => {
			if (!activeHostUrl) {
				throw new Error(hostServiceUnavailableMessage);
			}
			return getHostServiceClientByUrl(activeHostUrl).providers.manage.mutate(
				input,
			);
		},
		onSuccess: () => {
			chatProviders.refresh();
			void queryClient.invalidateQueries({
				queryKey: V2_AGENT_CONFIGS_QUERY_KEY,
			});
			void queryClient.refetchQueries({
				queryKey: V2_AGENT_CONFIGS_QUERY_KEY,
			});
			toast.success(
				t({
					message: "Provider updated",
				}),
			);
		},
		onError: (err) =>
			toast.error(
				errorMessage(
					err,
					t({
						message: "Failed to update provider",
					}),
				),
			),
	});

	const requireHost = () => {
		if (!activeHostUrl) throw new Error(hostServiceUnavailableMessage);
		return activeHostUrl;
	};

	return (
		<section className="space-y-4">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h3 className="text-base font-medium">
						<Trans>Chat Agent Marketplace</Trans>
					</h3>
					<p className="mt-1 text-sm text-muted-foreground">
						<Trans>
							Add chat agents to the host that runs your agents. Each install
							needs your approval on that host.
						</Trans>
					</p>
				</div>
				<Button
					size="sm"
					variant={isOpen ? "secondary" : "default"}
					aria-expanded={isOpen}
					onClick={() => setIsOpen((open) => !open)}
				>
					<Store className="size-3.5" />
					{isOpen ? (
						<Trans>Close</Trans>
					) : (
						<Trans>Open Chat Agent Marketplace</Trans>
					)}
				</Button>
			</div>
			{isOpen && (
				<div className="rounded-lg border">
					<ProviderMarketplace
						providers={chatProviders.providers}
						isLoading={chatProviders.isLoading}
						canManage={chatProviders.canManage}
						hostUrl={activeHostUrl}
						unavailableMessage={
							!activeHostUrl
								? hostServiceUnavailableMessage
								: chatProviders.revision === "legacy"
									? t({
											message:
												"This host does not support downloadable providers yet. Update the host to use the Chat Agent Marketplace.",
										})
									: null
						}
						onPreviewCatalog={async ({ url }) =>
							getHostServiceClientByUrl(
								requireHost(),
							).providers.previewCatalog.mutate({ url })
						}
						onStageProvider={async (input) =>
							getHostServiceClientByUrl(
								requireHost(),
							).providers.stage.mutate(input)
						}
						onPreviewPack={async (input) =>
							getHostServiceClientByUrl(
								requireHost(),
							).providers.previewPack.mutate(input)
						}
						onStagePack={async (input) =>
							getHostServiceClientByUrl(
								requireHost(),
							).providers.stagePack.mutate(input)
						}
						pendingKey={
							providerManageMutation.isPending &&
							providerManageMutation.variables
								? `${providerManageMutation.variables.id}:${providerManageMutation.variables.action}`
								: null
						}
						onManage={(input) => providerManageMutation.mutate(input)}
						onRefresh={() => chatProviders.refresh()}
					/>
				</div>
			)}
		</section>
	);
}
