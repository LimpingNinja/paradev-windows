import { win32 } from "node:path";

/**
 * node-pty quotes Windows args with C-runtime `\"` escapes, which cmd.exe does
 * not parse. For `cmd /s /c <command>` the command goes through verbatim:
 * /s makes cmd strip only the outer quotes this adds.
 */
export function ptySpawnArgs(
	shell: string,
	argv: string[],
	platform: NodeJS.Platform = process.platform,
): string[] | string {
	if (platform !== "win32") return argv;
	if (
		win32
			.basename(shell)
			.toLowerCase()
			.replace(/\.exe$/, "") !== "cmd"
	) {
		return argv;
	}
	const commandIndex = argv.findIndex((arg) => arg.toLowerCase() === "/c");
	const switches = argv.slice(0, commandIndex);
	if (commandIndex < 0 || !switches.some((arg) => arg.toLowerCase() === "/s")) {
		return argv;
	}
	const command = argv.slice(commandIndex + 1).join(" ");
	return [...switches, "/c", `"${command}"`].join(" ");
}
