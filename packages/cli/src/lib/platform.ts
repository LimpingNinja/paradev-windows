import { CANONICAL_URLS } from "@superset/shared/constants";

export const IS_WINDOWS = process.platform === "win32";

/** File name of the CLI executable inside a standalone install's bin/. */
export function cliExecutableName(): string {
	return IS_WINDOWS ? "superset.exe" : "superset";
}

/** File name of the host launcher inside a standalone install's bin/. */
export function hostLauncherName(): string {
	return IS_WINDOWS ? "superset-host.cmd" : "superset-host";
}

/** Command that installs the standalone CLI on this platform. */
export function installCommand(): string {
	return IS_WINDOWS
		? `irm ${CANONICAL_URLS.MARKETING}/cli/install.ps1 | iex`
		: `curl -fsSL ${CANONICAL_URLS.MARKETING}/cli/install.sh | sh`;
}

/** The distribution target name for this machine, or null when unsupported. */
export function currentTarget(): string | null {
	const arch = process.arch === "arm64" ? "arm64" : "x64";
	switch (process.platform) {
		case "darwin":
			return `darwin-${arch}`;
		case "linux":
			return `linux-${arch}`;
		case "win32":
			return arch === "x64" ? "win32-x64" : null;
		default:
			return null;
	}
}
