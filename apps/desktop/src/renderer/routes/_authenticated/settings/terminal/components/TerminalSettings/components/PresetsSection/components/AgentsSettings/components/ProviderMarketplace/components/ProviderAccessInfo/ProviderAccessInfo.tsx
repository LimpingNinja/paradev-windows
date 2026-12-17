import { Trans, useLingui } from "@lingui/react/macro";
import type { ProviderManifest } from "@superset/shared/chat-providers";
import { Badge } from "@superset/ui/badge";
import { ShieldCheck } from "lucide-react";

type Access = ProviderManifest["access"][number];
type Capability = ProviderManifest["capabilities"][number];

export function accessLabel(
	access: Access,
	t: ReturnType<typeof useLingui>["t"],
): string {
	switch (access) {
		case "workspace":
			return t({ message: "Read the workspace" });
		case "workspaceWrite":
			return t({ message: "Write to the workspace" });
		case "login":
			return t({ message: "Use your vendor account" });
		case "usage":
			return t({ message: "Read local usage and history" });
		case "managedTools":
			return t({ message: "Use managed tools" });
		case "process":
			return t({ message: "Run processes on this host" });
		case "vendorNetwork":
			return t({ message: "Contact the vendor service" });
		case "delegation":
			return t({ message: "Delegate work to other agents" });
	}
}

export function accessDescription(
	access: Access,
	t: ReturnType<typeof useLingui>["t"],
): string {
	switch (access) {
		case "workspace":
			return t({
				message:
					"The host may pass workspace files and context to this provider.",
			});
		case "workspaceWrite":
			return t({
				message: "This provider may create and change files in the workspace.",
			});
		case "login":
			return t({
				message:
					"This provider may use the account you sign in with on this host.",
			});
		case "usage":
			return t({
				message:
					"This provider may read local usage records and history to show quota and past use. This is separate from chat access.",
			});
		case "managedTools":
			return t({
				message:
					"This provider may call tools that the host manages for this workspace.",
			});
		case "process":
			return t({
				message:
					"This provider runs executable code on this host. It is trusted code, not a sandbox.",
			});
		case "vendorNetwork":
			return t({
				message:
					"This provider may send requests to its vendor over the network.",
			});
		case "delegation":
			return t({
				message: "This provider may ask other agents to do parts of the work.",
			});
	}
}

export function capabilityLabel(
	capability: Capability,
	t: ReturnType<typeof useLingui>["t"],
): string {
	switch (capability) {
		case "chat":
			return t({ message: "Chat" });
		case "terminal":
			return t({ message: "Terminal" });
		case "models":
			return t({ message: "Model list" });
		case "quota":
			return t({ message: "Quota" });
		case "history":
			return t({ message: "History import" });
		case "resume":
			return t({ message: "Resume sessions" });
		case "fork":
			return t({ message: "Fork sessions" });
		case "steer":
			return t({ message: "Steer a running session" });
		case "tools":
			return t({ message: "Tools" });
		case "images":
			return t({ message: "Images" });
		case "nativeChildren":
			return t({ message: "Child sessions" });
		case "controls":
			return t({ message: "Custom controls" });
		case "delegate":
			return t({ message: "Delegation" });
	}
}

export function ProviderAccessList({ access }: { access: readonly Access[] }) {
	const { t } = useLingui();
	if (access.length === 0) {
		return (
			<p className="text-xs text-muted-foreground">
				<Trans>This provider declares no extra access.</Trans>
			</p>
		);
	}
	return (
		<ul className="space-y-2">
			{access.map((item) => (
				<li key={item} className="flex gap-2 text-xs">
					<ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
					<span>
						<span className="font-medium text-foreground">
							{accessLabel(item, t)}
						</span>
						<span className="text-muted-foreground">
							{" "}
							— {accessDescription(item, t)}
						</span>
					</span>
				</li>
			))}
		</ul>
	);
}

export function ProviderCapabilityBadges({
	capabilities,
}: {
	capabilities: readonly Capability[];
}) {
	const { t } = useLingui();
	return (
		<div className="flex flex-wrap gap-1">
			{capabilities.map((capability) => (
				<Badge key={capability} variant="outline">
					{capabilityLabel(capability, t)}
				</Badge>
			))}
		</div>
	);
}
