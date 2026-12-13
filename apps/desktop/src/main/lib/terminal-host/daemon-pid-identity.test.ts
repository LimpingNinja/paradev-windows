import { expect, test } from "bun:test";
import { isTerminalHostCommandLine } from "./daemon-pid-identity";

const script =
	"C:\\Users\\dev\\AppData\\Local\\Programs\\Paradev\\resources\\app.asar\\dist\\main\\terminal-host.js";

test("matches the daemon by its script path", () => {
	expect(
		isTerminalHostCommandLine(
			`"C:\\Users\\dev\\AppData\\Local\\Programs\\Paradev\\Paradev.exe" "${script}"`,
			script,
		),
	).toBe(true);
});

test("is case-insensitive like Windows paths", () => {
	expect(
		isTerminalHostCommandLine(
			`"C:\\Users\\dev\\AppData\\Local\\Programs\\Paradev\\Paradev.exe" "${script.toUpperCase()}"`,
			script,
		),
	).toBe(true);
});

test("rejects another process of the same EXE", () => {
	const renderer =
		'"C:\\Users\\dev\\AppData\\Local\\Programs\\Paradev\\Paradev.exe" --type=renderer --user-data-dir="C:\\Users\\dev\\AppData\\Roaming\\Paradev"';
	expect(isTerminalHostCommandLine(renderer, script)).toBe(false);
});

test("rejects a host-service, which shares the EXE but not the daemon script", () => {
	const hostService =
		'"C:\\Users\\dev\\AppData\\Local\\Programs\\Paradev\\Paradev.exe" "C:\\Users\\dev\\AppData\\Local\\Programs\\Paradev\\resources\\app.asar\\dist\\main\\index.js"';
	expect(isTerminalHostCommandLine(hostService, script)).toBe(false);
});

test("rejects an empty command line, which proves nothing", () => {
	expect(isTerminalHostCommandLine("", script)).toBe(false);
	expect(isTerminalHostCommandLine("   ", script)).toBe(false);
});
