import { spawn } from "node:child_process";
import { env } from "./env";

/**
 * A cloud workspace sandbox ships `xdg-utils` and sets `DISPLAY`, so
 * `xdg-open` spawns happily and the page lands on a display nobody is
 * looking at. The same goes for an SSH session. Neither failure is one the
 * launcher can report, so it has to be ruled out before spawning.
 */
export function canReachDesktop(): boolean {
	return !(
		process.env.IS_SANDBOX ||
		process.env.SSH_CONNECTION ||
		process.env.SSH_TTY
	);
}

export function desktopWorkspaceLink(
	workspaceId: string,
	options?: { sessionId?: string },
): string {
	// Desktops before the route rename only know v2-workspace; newer ones rewrite it.
	const base = `paradev://v2-workspace/${workspaceId}`;
	if (!options?.sessionId) return base;
	const params = new URLSearchParams({ sessionId: options.sessionId });
	return `${base}?${params.toString()}`;
}

export function workspaceLinks(workspaceId: string): {
	url: string;
	webUrl: string;
} {
	return {
		url: desktopWorkspaceLink(workspaceId),
		webUrl: new URL(
			`/workspaces/${workspaceId}`,
			env.SUPERSET_WEB_URL,
		).toString(),
	};
}

// `cmd /c start` re-parses the URL, so `&` in a query string ends the command.
export function openUrlCommand(
	url: string,
	platform: NodeJS.Platform = process.platform,
): [string, string[]] {
	if (platform === "darwin") return ["open", [url]];
	if (platform === "win32")
		return ["rundll32.exe", ["url.dll,FileProtocolHandler", url]];
	return ["xdg-open", [url]];
}

export function openUrl(url: string): Promise<void> {
	const [bin, args] = openUrlCommand(url);

	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, { stdio: "ignore", detached: true });
		child.once("error", reject);
		child.once("spawn", () => {
			child.unref();
			resolve();
		});
	});
}
