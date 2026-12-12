import { afterEach, describe, expect, it } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliFloor } from "./acpCatalogue";
import {
	agentCliCommand,
	agentCliUnsupported,
	clearAgentCliCache,
	findOnPath,
	resolveAgentCli,
	resolveWindowsProgram,
} from "./agentCli";

describe("agentCliUnsupported", () => {
	it("names the version to install when nothing is found", () => {
		const message = agentCliUnsupported({
			binary: "codex",
			minVersion: "0.160.0",
			found: null,
			upgrade: "npm i -g @openai/codex@latest",
		});
		expect(message).toContain("codex was not found");
		expect(message).toContain("0.160.0");
		expect(message).toContain("npm i -g @openai/codex@latest");
	});

	it("names both versions when one is too old", () => {
		const message = agentCliUnsupported({
			binary: "gemini",
			minVersion: "0.62.0",
			found: "0.2.1",
			upgrade: "npm i -g @google/gemini-cli@latest",
		});
		expect(message).toContain("0.62.0 or newer");
		expect(message).toContain("0.2.1 is installed");
	});

	it("omits an upgrade command it was not given", () => {
		expect(
			agentCliUnsupported({
				binary: "opencode",
				minVersion: "1.15.5",
				found: "1.0.0",
			}),
		).not.toContain("Upgrade with");
	});
});

describe("claude hints", () => {
	const claude = { binary: "claude", ...cliFloor("claude-acp") };

	it("installs a missing claude without npm", () => {
		const message = agentCliUnsupported({ ...claude, found: null });
		expect(message).toContain("Install with: ");
		expect(message).toContain("claude.ai/install");
		expect(message).not.toContain("npm");
	});

	it("still upgrades an old claude the way it was installed", () => {
		const message = agentCliUnsupported({ ...claude, found: "2.0.0" });
		expect(message).toContain(
			"Upgrade with: npm i -g @anthropic-ai/claude-code@latest",
		);
	});
});

describe("resolveAgentCli", () => {
	const dirs: string[] = [];
	afterEach(() => {
		clearAgentCliCache();
		for (const dir of dirs.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});

	it.skipIf(process.platform === "win32")(
		"sees an update made right after a too-old version was rejected",
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "agent-cli-"));
			dirs.push(dir);
			const binary = join(dir, "paradev-test-agent");
			const install = (version: string) => {
				writeFileSync(binary, `#!/bin/sh\necho ${version}\n`);
				chmodSync(binary, 0o755);
			};
			const resolve = () =>
				resolveAgentCli({
					binary: "paradev-test-agent",
					minVersion: "2.0.0",
					env: async () => ({ PATH: dir }),
				});

			install("1.0.0");
			await expect(resolve()).rejects.toThrow("1.0.0 is installed");
			install("2.1.0");
			expect((await resolve()).version).toBe("2.1.0");
		},
	);

	it.skipIf(process.platform !== "win32")(
		"resolves a native agent from a quoted directory in Windows Path",
		() => {
			const dir = mkdtempSync(join(tmpdir(), "agent cli-"));
			dirs.push(dir);
			const binary = join(dir, "paradev-test-agent.exe");
			writeFileSync(binary, "");
			const env = { Path: `"${dir}"` };
			expect(agentCliCommand("paradev-test-agent", env)).toBe(binary);
			expect(findOnPath("paradev-test-agent", env)).toBe(binary);
		},
	);

	it.skipIf(process.platform !== "win32")(
		"resolveWindowsProgram follows npm shims to the exe and to node scripts",
		() => {
			const dir = mkdtempSync(join(tmpdir(), "agent cli-"));
			dirs.push(dir);
			const env = { Path: dir };

			const exe = join(dir, "node_modules", "pkg", "agent.exe");
			mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
			writeFileSync(exe, "");
			writeFileSync(
				join(dir, "native-agent.cmd"),
				'"%dp0%\\node_modules\\pkg\\agent.exe" %*',
			);
			expect(resolveWindowsProgram("native-agent", env)).toEqual({
				file: exe,
				args: [],
			});

			const script = join(dir, "node_modules", "pkg", "cli.js");
			writeFileSync(script, "");
			writeFileSync(join(dir, "node.exe"), "");
			writeFileSync(
				join(dir, "js-agent.cmd"),
				'"%dp0%\\node_modules\\pkg\\cli.js" %*',
			);
			expect(resolveWindowsProgram("js-agent", env)).toEqual({
				file: join(dir, "node.exe"),
				args: [script],
			});

			expect(resolveWindowsProgram("missing-agent", env)).toBeNull();
			expect(resolveWindowsProgram(join(dir, "agent.cmd"), env)).toBeNull();
		},
	);
});
