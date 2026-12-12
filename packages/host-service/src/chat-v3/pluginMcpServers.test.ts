import { expect, test } from "bun:test";
import { join } from "node:path";
import { chatPluginServers, pluginCliPath } from "./pluginMcpServers";

const env = { SUPERSET_HOME_DIR: "/test profile" };
const enabled = [{ name: "linear", marketplace: "superset" }];
test("a connected plugin runs through the bundled CLI with no inline authorization", () => {
	expect(
		chatPluginServers(
			enabled,
			"superset auth mcp-headers",
			"/app path/superset",
			env,
		),
	).toEqual([
		{
			name: "linear",
			command: "/app path/superset",
			args: ["mcp", "serve", "linear"],
			env,
		},
	]);
});
test("the next launch omits removed, unreadable and skills-only installations", () => {
	for (const installed of [
		[],
		null,
		[{ name: "test", marketplace: "organization-team", tools: false }],
		[{ name: "linear", marketplace: "foreign" }],
	]) {
		expect(chatPluginServers(installed, "helper", "superset", env)).toEqual([]);
	}
});
test("sandbox plugins keep the original proxy endpoint and use no local CLI", () => {
	expect(chatPluginServers(enabled, undefined, "superset", env)).toEqual([
		{
			name: "linear",
			type: "http",
			url: expect.stringMatching(/\/mcp\/plugins\/superset\/linear$/),
			headers: {},
		},
	]);
});
test("local plugin commands retain their argument boundaries", () => {
	expect(
		chatPluginServers(
			[{ name: "chrome-devtools", marketplace: "superset" }],
			"helper",
			"superset",
			env,
		),
	).toEqual([
		{
			name: "chrome-devtools",
			command: "npx",
			args: ["-y", "chrome-devtools-mcp@latest"],
			env: {},
		},
	]);
});
test("Windows resolves a native executable for both the desktop and standalone bridge", () => {
	const desktop = join(
		"Test - Paradev",
		"resources",
		"resources",
		"bin",
		"superset.exe",
	);
	const standalone = join("bridge", "bin", "superset.exe");
	const exists = (file: string) => [desktop, standalone].includes(file);
	expect(
		pluginCliPath(
			join("Test - Paradev", "Test - Paradev.exe"),
			"win32",
			exists,
		),
	).toBe(desktop);
	expect(
		pluginCliPath(join("bridge", "lib", "node.exe"), "win32", exists),
	).toBe(standalone);
});
test("the dev host resolves a sibling bundled CLI, never a command from the workspace", () => {
	const entry = join("dist", "main", "host-service.js");
	const cli = join("dist", "resources", "bin", "superset.exe");
	expect(
		pluginCliPath("node.exe", "win32", (candidate) => candidate === cli, entry),
	).toBe(cli);
	expect(pluginCliPath("node.exe", "win32", () => false, entry)).toBeNull();
});
