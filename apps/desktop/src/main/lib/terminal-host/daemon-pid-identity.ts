/**
 * Whether a Windows process command line is the terminal-host daemon we own.
 *
 * In a packaged app the main process, renderers, host-service and the
 * terminal-host daemon all run the same EXE, so an image-name check cannot
 * tell a recycled pid apart from our daemon. The Unix path matches the daemon
 * script in `ps` output; this is the same argv identity check for a Windows
 * command line.
 */
export function isTerminalHostCommandLine(
	commandLine: string,
	daemonScriptPath: string,
): boolean {
	const command = commandLine.trim().toLowerCase();
	if (!command) return false;
	const script = daemonScriptPath.trim().toLowerCase();
	if (!script) return false;
	return command.includes(script) || command.includes("terminal-host");
}
