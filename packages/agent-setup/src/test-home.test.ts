import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveUserHomeDir } from "./paths";
import { setTestUserHome } from "./test-home";

describe("setTestUserHome", () => {
	it("points the user home and Windows config roots at the temp dir", () => {
		const home = mkdtempSync(path.join(os.tmpdir(), "agent-setup-home-"));
		const restore = setTestUserHome(home);
		try {
			expect(resolveUserHomeDir()).toBe(home);
			expect(process.env.HOME).toBe(home);
			expect(process.env.USERPROFILE).toBe(home);
			expect(path.join(process.env.HOMEDRIVE ?? "", process.env.HOMEPATH ?? "")).toBe(
				home,
			);
			expect(process.env.APPDATA).toBe(path.join(home, "AppData", "Roaming"));
			expect(process.env.LOCALAPPDATA).toBe(path.join(home, "AppData", "Local"));
			if (process.platform === "win32") expect(os.homedir()).toBe(home);
		} finally {
			restore();
			rmSync(home, { recursive: true, force: true });
		}
	});
});
