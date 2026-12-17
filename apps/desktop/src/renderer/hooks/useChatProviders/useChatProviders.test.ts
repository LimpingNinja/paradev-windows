import { describe, expect, it } from "bun:test";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	chatHarnessFor,
	legacyChatProviders,
	resolveProviderLookups,
} from "./useChatProviders";

function provider(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
		id: "muse",
		harness: "muse-msp",
		label: "Muse Code",
		binary: "muse",
		description: "",
		publisher: "paradev",
		version: "1.0.0",
		source: "installed",
		state: "ready",
		digest: "sha256:abc",
		access: [],
		capabilities: ["chat"],
		...overrides,
	};
}

describe("legacyChatProviders", () => {
	it("lists the built-in chat presets as ready", () => {
		const providers = legacyChatProviders();
		expect(providers.map((entry) => entry.id)).toContain("claude");
		expect(providers.map((entry) => entry.id)).toContain("codex");
		expect(providers.find((entry) => entry.id === "claude")).toMatchObject({
			harness: "claude-acp",
			state: "ready",
		});
		expect(providers.map((entry) => entry.id)).not.toContain("amp");
	});
});

describe("resolveProviderLookups", () => {
	it("answers strictly from a loaded snapshot", () => {
		const lookups = resolveProviderLookups([provider()]);
		expect(chatHarnessFor(lookups, "muse")).toBe("muse-msp");
		expect(lookups.byPreset("claude")).toBeUndefined();
		expect(lookups.byHarness("muse-msp")?.id).toBe("muse");
	});

	it("keeps a disabled provider readable by harness but not launchable", () => {
		const lookups = resolveProviderLookups([provider({ state: "disabled" })]);
		expect(lookups.byPreset("muse")).toBeUndefined();
		expect(chatHarnessFor(lookups, "muse")).toBeUndefined();
		expect(lookups.byHarness("muse-msp")).toMatchObject({
			id: "muse",
			state: "disabled",
		});
	});

	it("does not name history from a staged catalog entry", () => {
		const lookups = resolveProviderLookups([
			provider({ source: "catalog", state: "available" }),
		]);
		expect(lookups.byHarness("muse-msp")).toBeUndefined();
	});

	it("names a pre-ACP journal harness from the built-ins for display only", () => {
		const lookups = resolveProviderLookups([provider()]);
		expect(lookups.byHarness("claude-code")?.id).toBe("claude");
		expect(lookups.byPreset("claude")).toBeUndefined();
	});

	it("falls back to the built-ins while the snapshot is unknown", () => {
		const lookups = resolveProviderLookups(null);
		expect(chatHarnessFor(lookups, "claude")).toBe("claude-acp");
		expect(lookups.byPreset("muse")).toBeUndefined();
		expect(lookups.byHarness("muse-msp")).toBeUndefined();
	});
});
