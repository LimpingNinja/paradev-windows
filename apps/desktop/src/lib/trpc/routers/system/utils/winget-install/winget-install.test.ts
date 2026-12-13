import { describe, expect, test } from "bun:test";
import {
	runWingetInstall,
	WINGET_GH_PACKAGE_ID,
	wingetInstallArgs,
} from "./winget-install";

describe("wingetInstallArgs", () => {
	test("requests the exact package without interactive prompts", () => {
		expect(wingetInstallArgs(WINGET_GH_PACKAGE_ID)).toEqual([
			"install",
			"--id",
			"GitHub.cli",
			"-e",
			"--source",
			"winget",
			"--disable-interactivity",
		]);
	});
});

describe("runWingetInstall", () => {
	test("succeeds only when the tool is found after the install", async () => {
		const base = { packageId: "Git.Git", run: async () => {} };
		expect(await runWingetInstall({ ...base, verify: async () => true })).toBe(
			true,
		);
		expect(await runWingetInstall({ ...base, verify: async () => false })).toBe(
			false,
		);
		expect(
			await runWingetInstall({
				...base,
				run: async () => {
					throw new Error("winget failed");
				},
				verify: async () => true,
			}),
		).toBe(false);
	});
});
