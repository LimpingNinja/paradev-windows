import { describe, expect, it } from "bun:test";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	classifyAgentConfig,
	groupAgentConfigs,
	reorderWithinGroup,
} from "./groupAgentConfigs";

function provider(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
		id: "example.studio",
		harness: "example-studio",
		label: "Example Studio",
		binary: "studio",
		description: "",
		publisher: "example",
		version: "1.0.0",
		source: "installed",
		state: "ready",
		digest: "sha256:abc",
		access: [],
		capabilities: ["chat"],
		...overrides,
	};
}

function config(presetId: string, command: string) {
	return { id: `id-${presetId}-${command}`, presetId, command };
}

describe("classifyAgentConfig", () => {
	it("puts an explicit preset with a ready chat provider in chat", () => {
		expect(
			classifyAgentConfig(
				config("example.studio", "studio"),
				[provider()],
				"loaded",
			),
		).toBe("chat");
	});

	it("keeps the terminal preset in console when its provider is not ready", () => {
		for (const state of [
			"disabled",
			"unavailable",
			"incompatible",
			"signed-out",
		] as const) {
			expect(
				classifyAgentConfig(
					config("example.studio", "studio"),
					[provider({ state })],
					"loaded",
				),
			).toBe("console");
		}
	});

	it("does not treat a catalog-only entry as a chat launch", () => {
		expect(
			classifyAgentConfig(
				config("example.studio", "studio"),
				[provider({ source: "catalog", state: "available" })],
				"loaded",
			),
		).toBe("console");
	});

	it("does not infer a dynamic provider from a custom command alone", () => {
		expect(
			classifyAgentConfig(config("custom", "studio"), [provider()], "loaded"),
		).toBe("console");
	});

	it("preserves legacy custom claude and codex inference", () => {
		expect(
			classifyAgentConfig(config("custom", "/bin/claude"), [], "loaded"),
		).toBe("chat");
		expect(
			classifyAgentConfig(
				config("custom:team", "C:\\Tools\\CODEX.EXE --yolo"),
				[],
				"loaded",
			),
		).toBe("chat");
	});

	it("does not bind a custom omp executable to a ready omp provider", () => {
		const ompProvider = provider({
			id: "omp",
			harness: "omp-acp",
			binary: "omp",
			label: "OMP",
		});
		expect(
			classifyAgentConfig(
				config("custom", "C:\\Tools\\omp.exe --yolo"),
				[ompProvider],
				"loaded",
			),
		).toBe("console");
		expect(
			classifyAgentConfig(config("omp", "omp.exe"), [ompProvider], "loaded"),
		).toBe("chat");
	});

	it("follows the host compiled fallback for an inferred custom agent", () => {
		expect(
			classifyAgentConfig(
				config("custom", "/bin/claude"),
				[
					provider({
						id: "claude",
						harness: "claude-acp",
						binary: "claude",
						state: "disabled",
					}),
				],
				"loaded",
			),
		).toBe("chat");
	});

	it("keeps a customized built-in preset in chat through the built-in fallback", () => {
		expect(
			classifyAgentConfig(config("claude", "my-claude-wrapper"), [], "loaded"),
		).toBe("chat");
	});

	it("uses the executable-aware launch preset, so a pi config running omp stays in console", () => {
		expect(classifyAgentConfig(config("pi", "omp --yolo"), [], "loaded")).toBe(
			"console",
		);
	});

	it("classifies built-ins on a legacy host without descriptors", () => {
		expect(classifyAgentConfig(config("codex", "codex"), [], "legacy")).toBe(
			"chat",
		);
		expect(classifyAgentConfig(config("amp", "amp"), [], "legacy")).toBe(
			"console",
		);
	});

	it("stays unknown while the host snapshot is still loading", () => {
		expect(classifyAgentConfig(config("claude", "claude"), [], "unknown")).toBe(
			"unknown",
		);
		expect(
			classifyAgentConfig(
				config("example.studio", "studio"),
				[provider()],
				"unknown",
			),
		).toBe("unknown");
	});
});

describe("groupAgentConfigs", () => {
	it("keeps host order inside both groups without duplicating a config", () => {
		const configs = [
			config("amp", "amp"),
			config("example.studio", "studio"),
			config("claude", "claude"),
			config("gemini", "gemini"),
			config("codex", "codex"),
		];
		const grouped = groupAgentConfigs(configs, [provider()], "loaded");
		expect(grouped.known).toBe(true);
		expect(grouped.chat.map((entry) => entry.presetId)).toEqual([
			"example.studio",
			"claude",
			"codex",
		]);
		expect(grouped.console.map((entry) => entry.presetId)).toEqual([
			"amp",
			"gemini",
		]);
		expect(grouped.chat.length + grouped.console.length).toBe(configs.length);
	});

	it("returns no groups while the snapshot is unknown", () => {
		expect(
			groupAgentConfigs([config("claude", "claude")], [], "unknown"),
		).toEqual({ known: false, chat: [], console: [] });
	});
});

describe("reorderWithinGroup", () => {
	const ordered = ["chat-1", "console-1", "chat-2", "console-2", "chat-3"];
	const chatGroup = ["chat-1", "chat-2", "chat-3"];

	it("rewrites only the dragged group's slots in the full id list", () => {
		expect(
			reorderWithinGroup(ordered, chatGroup, chatGroup, "chat-1", "chat-3"),
		).toEqual(["chat-2", "console-1", "chat-3", "console-2", "chat-1"]);
	});

	it("only reorders visible slots, so a hidden same-group row stays put", () => {
		const visible = ["chat-1", "chat-3"];
		expect(
			reorderWithinGroup(ordered, chatGroup, visible, "chat-1", "chat-3"),
		).toEqual(["chat-3", "console-1", "chat-2", "console-2", "chat-1"]);
		expect(
			reorderWithinGroup(ordered, chatGroup, visible, "chat-3", "chat-1"),
		).toEqual(["chat-3", "console-1", "chat-2", "console-2", "chat-1"]);
	});

	it("refuses moves into another group, onto a hidden row, and no-op moves", () => {
		const visible = ["chat-1", "chat-3"];
		expect(
			reorderWithinGroup(ordered, chatGroup, chatGroup, "chat-1", "console-1"),
		).toBeNull();
		expect(
			reorderWithinGroup(ordered, chatGroup, chatGroup, "console-1", "chat-2"),
		).toBeNull();
		expect(
			reorderWithinGroup(ordered, chatGroup, visible, "chat-1", "chat-2"),
		).toBeNull();
		expect(
			reorderWithinGroup(ordered, chatGroup, chatGroup, "chat-2", "chat-2"),
		).toBeNull();
		expect(
			reorderWithinGroup(ordered, chatGroup, chatGroup, "chat-1", "missing"),
		).toBeNull();
	});
});
