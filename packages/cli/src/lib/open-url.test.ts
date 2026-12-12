import { expect, test } from "bun:test";
import { env } from "./env";
import { openUrlCommand, workspaceLinks } from "./open-url";

test("workspaceLinks gives the deep link and the web handoff link on SUPERSET_WEB_URL", () => {
	const id = "b502bf30-8693-4815-be65-795035e0ce5f";
	const { url, webUrl } = workspaceLinks(id);
	expect(url).toBe(`paradev://v2-workspace/${id}`);
	const web = new URL(webUrl);
	expect(web.origin).toBe(new URL(env.SUPERSET_WEB_URL).origin);
	expect(web.pathname).toBe(`/workspaces/${id}`);
});

test("openUrlCommand passes a URL with & to Windows as one argument, without a shell", () => {
	const url = "https://example.com/callback?a=1&b=2";
	expect(openUrlCommand(url, "win32")).toEqual([
		"rundll32.exe",
		["url.dll,FileProtocolHandler", url],
	]);
	expect(openUrlCommand(url, "darwin")).toEqual(["open", [url]]);
});
