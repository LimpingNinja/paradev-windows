import { describe, expect, it } from "bun:test";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	chatHarnessForConfig,
	chatPresetIdForConfig,
	configMatchesChatPreset,
	presetIdForChatHarness,
	storedChatHarnessForConfig,
} from "./agent-config";

const provider: ProviderDescriptor = {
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
};

describe("dynamic chat config resolution", () => {
	it("binds only an explicit preset to a ready provider", () => {
		const explicit = { presetId: "example.studio", command: "studio" };
		const inferred = { presetId: "custom", command: "studio" };
		expect(chatPresetIdForConfig(explicit, [provider])).toBe("example.studio");
		expect(chatHarnessForConfig(explicit, [provider])).toBe("example-studio");
		expect(chatPresetIdForConfig(inferred, [provider])).toBeUndefined();
		expect(chatHarnessForConfig(inferred, [provider])).toBeUndefined();
	});

	it("keeps stored identity for a disabled or removed provider", () => {
		const explicit = { presetId: "example.studio", command: "studio" };
		const gone = { ...provider, state: "unavailable" as const };
		expect(chatHarnessForConfig(explicit, [gone])).toBeUndefined();
		expect(storedChatHarnessForConfig(explicit, [gone])).toBe("example-studio");
		expect(presetIdForChatHarness("example-studio", [gone])).toBe(
			"example.studio",
		);
		expect(presetIdForChatHarness("example-studio", [])).toBeUndefined();
	});

	it("preserves legacy custom claude inference and profile matching", () => {
		const custom = { presetId: "custom", command: "/bin/claude" };
		expect(chatPresetIdForConfig(custom, [])).toBe("claude");
		expect(chatHarnessForConfig(custom, [])).toBe("claude-acp");
		expect(configMatchesChatPreset(custom, "claude", [])).toBe(true);
		expect(configMatchesChatPreset(custom, "codex", [])).toBe(false);
		expect(
			configMatchesChatPreset(
				{ presetId: "example.studio", command: "studio" },
				"example.studio",
				[],
			),
		).toBe(true);
	});
});
