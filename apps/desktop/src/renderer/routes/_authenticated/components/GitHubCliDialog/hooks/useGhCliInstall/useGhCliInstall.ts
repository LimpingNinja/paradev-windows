import { electronTrpc } from "renderer/lib/electron-trpc";

const GH_CLI_HOME_URL = "https://cli.github.com/";
const isMac = navigator.platform.toUpperCase().includes("MAC");

export type GhInstallRoute = "dialog" | "website" | "pending";

export function ghInstallRoute({
	isMac,
	packageManager,
}: {
	isMac: boolean;
	packageManager: { pending: boolean; installed: boolean | undefined };
}): GhInstallRoute {
	if (isMac || packageManager.installed === true) return "dialog";
	return packageManager.pending ? "pending" : "website";
}

/**
 * Opens the install dialog where the app can install gh: on macOS, with
 * Homebrew on Linux, or with winget on Windows. Otherwise opens GitHub
 * CLI's website. `pending` is true while package manager detection runs;
 * callers disable the action until then.
 */
export function useGhCliInstall(
	openInstallDialog: () => void,
	{ enabled = true }: { enabled?: boolean } = {},
): { install: () => void; pending: boolean } {
	const packageManager = electronTrpc.system.detectBrew.useQuery(undefined, {
		enabled: enabled && !isMac,
	});
	const route = ghInstallRoute({
		isMac,
		packageManager: {
			pending: packageManager.isPending,
			installed: packageManager.data?.installed,
		},
	});
	return {
		pending: enabled && route === "pending",
		install: () => {
			if (route === "dialog") openInstallDialog();
			else if (route === "website") {
				window.open(GH_CLI_HOME_URL, "_blank", "noopener,noreferrer");
			}
		},
	};
}
