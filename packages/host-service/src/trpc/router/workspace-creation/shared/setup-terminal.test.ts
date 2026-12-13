import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveInitialCommand } from "./setup-terminal";

const PROJECT_ID = "11111111-1111-1111-1111-111111111111";

interface Sandbox {
	repoPath: string;
	appHomeDir: string;
	cleanup: () => void;
}

function createSandbox(): Sandbox {
	const root = mkdtempSync(join(tmpdir(), "setup-terminal-test-"));
	const repoPath = join(root, "repo");
	const appHomeDir = join(root, "home");
	mkdirSync(repoPath, { recursive: true });
	mkdirSync(appHomeDir, { recursive: true });
	return {
		repoPath,
		appHomeDir,
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	};
}

function writeConfig(repoPath: string, content: object) {
	const dir = join(repoPath, ".superset");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "config.json"), JSON.stringify(content), "utf-8");
}

function writeFallbackScript(repoPath: string) {
	const dir = join(repoPath, ".superset");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "setup.sh"), "#!/bin/bash\necho hi\n", "utf-8");
}

describe("resolveInitialCommand", () => {
	let sandbox: Sandbox;

	beforeEach(() => {
		sandbox = createSandbox();
	});

	afterEach(() => {
		sandbox.cleanup();
	});

	function resolve() {
		return resolveInitialCommand({
			repoPath: sandbox.repoPath,
			projectId: PROJECT_ID,
			appHomeDir: sandbox.appHomeDir,
		});
	}

	it("returns null when no config and no fallback script exist", () => {
		expect(resolve()).toBeNull();
	});

	it("joins multi-line setup commands with ' && '", () => {
		writeConfig(sandbox.repoPath, {
			setup: ["bun install", "bun run db:migrate"],
		});
		expect(resolve()).toEqual({
			initialCommand: "bun install && bun run db:migrate",
		});
	});

	it.skipIf(process.platform !== "win32")(
		"runs the agent only when every setup command succeeds in Windows PowerShell",
		() => {
			for (const [command, output] of [
				["Write-Output setup", ["install", "setup", "agent"]],
				["cmd.exe /d /c exit 7", ["install"]],
			] as const) {
				writeConfig(sandbox.repoPath, {
					setup: ["Write-Output install", command],
				});
				const launch = resolveInitialCommand({
					repoPath: sandbox.repoPath,
					appHomeDir: sandbox.appHomeDir,
					projectId: PROJECT_ID,
					shell: "powershell.exe",
					chainCommand: "Write-Output agent",
				});
				expect(launch).not.toBeNull();
				const result = spawnSync(
					"powershell.exe",
					[
						"-NoProfile",
						"-NonInteractive",
						"-Command",
						launch?.initialCommand ?? "",
					],
					{ encoding: "utf8", timeout: 2_000, windowsHide: true },
				);
				expect(result.error).toBeUndefined();
				expect(result.stderr).toBe("");
				expect(result.stdout.trim().split(/\r?\n/)).toEqual([...output]);
			}
		},
	);

	it("returns the single command when setup has only one line", () => {
		writeConfig(sandbox.repoPath, { setup: ["bun install"] });
		expect(resolve()).toEqual({ initialCommand: "bun install" });
	});

	it("falls back to bash <repoPath>/.superset/setup.sh when config is empty", () => {
		writeConfig(sandbox.repoPath, { setup: [], teardown: [] });
		writeFallbackScript(sandbox.repoPath);

		expect(resolve()).toEqual({
			initialCommand: `bash '${join(sandbox.repoPath, ".superset", "setup.sh")}'`,
		});
	});

	it("falls back to setup.sh when no config.json exists at all", () => {
		writeFallbackScript(sandbox.repoPath);
		expect(resolve()).toEqual({
			initialCommand: `bash '${join(sandbox.repoPath, ".superset", "setup.sh")}'`,
		});
	});

	it("config setup wins over the fallback script", () => {
		writeConfig(sandbox.repoPath, { setup: ["bun install"] });
		writeFallbackScript(sandbox.repoPath);
		expect(resolve()).toEqual({ initialCommand: "bun install" });
	});

	it("carries config cwd for the terminal session", () => {
		writeConfig(sandbox.repoPath, { setup: ["bun install"], cwd: "apps/web" });
		expect(resolve()).toEqual({
			initialCommand: "bun install",
			cwd: "apps/web",
		});
	});

	it("ignores teardown when resolving the setup command", () => {
		writeConfig(sandbox.repoPath, {
			setup: [],
			teardown: ["docker compose down"],
		});
		expect(resolve()).toBeNull();
	});

	it("filters whitespace-only setup entries", () => {
		writeConfig(sandbox.repoPath, {
			setup: ["", "   ", "bun install", "\n"],
		});
		expect(resolve()).toEqual({ initialCommand: "bun install" });
	});

	it("escapes single quotes in fallback path", () => {
		const sandboxWithQuote = createSandbox();
		try {
			const trickyRepo = join(sandboxWithQuote.repoPath, "it's a repo");
			writeFallbackScript(trickyRepo);
			const cmd = resolveInitialCommand({
				repoPath: trickyRepo,
				projectId: PROJECT_ID,
				appHomeDir: sandboxWithQuote.appHomeDir,
			})?.initialCommand;
			expect(cmd).toContain("'\\''");
			// Verify the escape sequence wraps the single quote correctly.
			expect(cmd).toBe(
				`bash '${join(trickyRepo, ".superset", "setup.sh").replace("'", "'\\''")}'`,
			);
		} finally {
			sandboxWithQuote.cleanup();
		}
	});

	it("worktree config wins over the main repo's when in scope", () => {
		writeConfig(sandbox.repoPath, { setup: ["from-main"] });
		const worktreePath = join(sandbox.repoPath, "..", "feature-worktree");
		writeConfig(worktreePath, { setup: ["from-worktree"] });

		expect(
			resolveInitialCommand({
				repoPath: sandbox.repoPath,
				projectId: PROJECT_ID,
				worktreePath,
				appHomeDir: sandbox.appHomeDir,
			}),
		).toEqual({ initialCommand: "from-worktree" });
	});

	it("falls back to the worktree setup.sh before the main repo's", () => {
		writeFallbackScript(sandbox.repoPath);
		const worktreePath = join(sandbox.repoPath, "..", "feature-worktree");
		writeFallbackScript(worktreePath);

		expect(
			resolveInitialCommand({
				repoPath: sandbox.repoPath,
				projectId: PROJECT_ID,
				worktreePath,
				appHomeDir: sandbox.appHomeDir,
			}),
		).toEqual({
			initialCommand: `bash '${join(worktreePath, ".superset", "setup.sh")}'`,
		});
	});
});
