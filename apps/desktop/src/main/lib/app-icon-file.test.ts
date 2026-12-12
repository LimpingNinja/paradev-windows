import { describe, expect, it } from "bun:test";
import { getAppIconFileCandidates } from "./app-icon-file";

describe("getAppIconFileCandidates", () => {
	it("uses the multi-size .ico on Windows", () => {
		expect(getAppIconFileCandidates("win32", "stable")).toEqual(["icon.ico"]);
		expect(getAppIconFileCandidates("win32", "canary")).toEqual([
			"icon-canary.ico",
			"icon.ico",
		]);
	});

	it("uses the PNG elsewhere and falls back to the stable icon", () => {
		expect(getAppIconFileCandidates("darwin", "dev")).toEqual([
			"icon-dev.png",
			"icon.png",
		]);
		expect(getAppIconFileCandidates("linux", "stable")).toEqual(["icon.png"]);
	});
});
