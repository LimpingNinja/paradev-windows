import { expect, test } from "bun:test";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	agentLoginCommand,
	agentLoginCommandForProvider,
} from "./agentLogin";

test("signs in the profile the agent launched with", () => {
	expect(agentLoginCommand("claude", {})).toBe("claude auth login");
	expect(
		agentLoginCommand("claude", { CLAUDE_CONFIG_DIR: "/Users/a/.claude-work" }),
	).toBe("CLAUDE_CONFIG_DIR='/Users/a/.claude-work' claude auth login");
	expect(agentLoginCommand("codex", { CODEX_HOME: "/h/it's" })).toBe(
		"CODEX_HOME='/h/it'\\''s' codex login",
	);
	expect(agentLoginCommand("agy", {})).toBe("agy acp --login");
	expect(agentLoginCommand("gemini", {})).toBeUndefined();
});

test("uses a dynamic provider's declared sign-in command", () => {
	const provider = {
		id: "example.studio",
		harness: "example-studio",
		label: "Example Studio",
		version: "1.0.0",
		description: "",
		publisher: "example",
		capabilities: ["chat"],
		access: [],
		binary: "studio",
		source: "installed",
		state: "ready",
		digest: "digest-1",
		signInCommand: "studio login",
	} as ProviderDescriptor;
	expect(agentLoginCommand("studio", {}, [provider])).toBe("studio login");
	expect(agentLoginCommand("example.studio", {}, [provider])).toBe(
		"studio login",
	);
	expect(agentLoginCommandForProvider(provider, {})).toBe("studio login");
	expect(agentLoginCommand("studio", {})).toBeUndefined();
});
