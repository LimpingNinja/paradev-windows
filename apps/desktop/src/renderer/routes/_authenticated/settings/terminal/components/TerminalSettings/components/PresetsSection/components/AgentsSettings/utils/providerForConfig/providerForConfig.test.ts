import { describe, expect, it } from "bun:test";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import {
	resolveAgentDetail,
	resolveProviderForConfig,
} from "./providerForConfig";

function descriptor(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
		id: "muse",
		harness: "muse-msp",
		label: "Muse Code",
		binary: "muse",
		description: "",
		publisher: "paradev",
		version: "1.2.0",
		source: "installed",
		state: "ready",
		digest: "sha256:abc",
		access: ["usage"],
		capabilities: ["chat", "models", "quota"],
		models: [{ id: "muse-1", label: "Muse 1" }],
		efforts: [{ id: "high", label: "High" }],
		startModes: {
			modes: [{ id: "onRequest", label: "Default" }],
			defaultModeId: "onRequest",
		},
		signInCommand: "muse login",
		...overrides,
	};
}

const museConfig = { presetId: "muse", command: "muse" };
const bundled = { hasBundledDefault: true, isCustom: false };

describe("resolveProviderForConfig", () => {
	it("matches an installed provider by preset id", () => {
		const match = resolveProviderForConfig(museConfig, [descriptor()]);
		expect(match.provider?.id).toBe("muse");
	});

	it("does not bind a custom profile from its command alone", () => {
		const match = resolveProviderForConfig(
			{ presetId: "custom", command: '"C:\\Program Files\\muse\\muse.exe"' },
			[descriptor()],
		);
		expect(match.provider).toBeNull();
		expect(match.catalogProvider).toBeNull();
	});

	it("keeps a catalog entry separate from an installed one", () => {
		const match = resolveProviderForConfig(museConfig, [
			descriptor({ source: "catalog", state: "available" }),
		]);
		expect(match.provider).toBeNull();
		expect(match.catalogProvider?.id).toBe("muse");
	});
});

describe("resolveAgentDetail", () => {
	it("shows quota, models and permissions for a ready installed Muse", () => {
		const result = resolveAgentDetail(
			museConfig,
			[descriptor()],
			"loaded",
			bundled,
		);
		expect(result.kind).toBe("ready");
		expect(result.showDetails).toBe(true);
		expect(result.showQuota).toBe(true);
		expect(result.showModels).toBe(true);
		expect(result.quotaAgent).toBe("muse");
		expect(result.quotaAliases).toContain("muse-msp");
	});

	it("shows details for an arbitrary ready installed provider", () => {
		const result = resolveAgentDetail(
			{ presetId: "acme", command: "acme" },
			[
				descriptor({
					id: "acme",
					harness: "acme-acp",
					binary: "acme",
					label: "Acme",
					capabilities: ["chat", "models"],
				}),
			],
			"loaded",
			{ hasBundledDefault: false, isCustom: false },
		);
		expect(result.kind).toBe("ready");
		expect(result.showDetails).toBe(true);
		expect(result.showQuota).toBe(false);
		expect(result.showModels).toBe(true);
	});

	it("does not label an unbound custom profile as a ready provider", () => {
		const result = resolveAgentDetail(
			{ presetId: "custom", command: "devin --permission-mode dangerous" },
			[
				descriptor({
					id: "devin",
					harness: "devin-acp",
					binary: "devin",
					label: "Devin",
				}),
			],
			"loaded",
			{ hasBundledDefault: false, isCustom: true },
		);
		expect(result.kind).toBe("custom");
		expect(result.provider).toBeNull();
		expect(result.showDetails).toBe(false);
		expect(result.quotaAgent).toBeNull();
	});

	it("probes a bundled preset on a legacy host without claiming terminal-only", () => {
		const result = resolveAgentDetail(museConfig, [], "legacy", bundled);
		expect(result.kind).toBe("legacy");
		expect(result.probe).toBe(true);
		expect(result.showDetails).toBe(true);
		expect(result.showQuota).toBe(true);
		expect(result.showModels).toBe(true);
		expect(result.quotaAgent).toBe("muse");
	});

	it("probes models only for a custom profile on a legacy host", () => {
		const result = resolveAgentDetail(
			{ presetId: "custom", command: "muse" },
			[],
			"legacy",
			{ hasBundledDefault: false, isCustom: true },
		);
		expect(result.kind).toBe("custom");
		expect(result.probe).toBe(true);
		expect(result.showQuota).toBe(false);
		expect(result.showModels).toBe(true);
		expect(result.quotaAgent).toBeNull();
	});

	it("does not probe while the snapshot is still unknown", () => {
		const result = resolveAgentDetail(museConfig, [], "unknown", bundled);
		expect(result.kind).toBe("unknown");
		expect(result.probe).toBe(false);
		expect(result.showDetails).toBe(false);
	});

	it("does not add detail panels for a built-in ready provider", () => {
		const result = resolveAgentDetail(
			{ presetId: "claude", command: "claude" },
			[
				descriptor({
					id: "claude",
					harness: "claude-acp",
					binary: "claude",
					label: "Claude",
					source: "builtin",
					capabilities: ["chat", "terminal", "models"],
				}),
			],
			"loaded",
			bundled,
		);
		expect(result.kind).toBe("ready");
		expect(result.showDetails).toBe(false);
	});

	it("hides details when the installed provider is disabled", () => {
		const result = resolveAgentDetail(
			museConfig,
			[descriptor({ state: "disabled" })],
			"loaded",
			bundled,
		);
		expect(result.kind).toBe("disabled");
		expect(result.showDetails).toBe(false);
	});

	it("hides details when the installed provider is unavailable", () => {
		const result = resolveAgentDetail(
			museConfig,
			[
				descriptor({
					state: "unavailable",
					detail: "muse was not found on this machine",
				}),
			],
			"loaded",
			bundled,
		);
		expect(result.kind).toBe("unavailable");
		expect(result.showDetails).toBe(false);
	});

	it("calls a removed provider missing, not unavailable", () => {
		const result = resolveAgentDetail(
			museConfig,
			[descriptor({ state: "unavailable", detail: undefined })],
			"loaded",
			bundled,
		);
		expect(result.kind).toBe("missing");
		expect(result.showDetails).toBe(false);
	});

	it("calls a catalog-only provider staged and hides details", () => {
		const result = resolveAgentDetail(
			museConfig,
			[descriptor({ source: "catalog", state: "available" })],
			"loaded",
			bundled,
		);
		expect(result.kind).toBe("staged");
		expect(result.showDetails).toBe(false);
	});

	it("calls a loaded host with no descriptor for an unknown preset missing", () => {
		const result = resolveAgentDetail(
			{ presetId: "acme", command: "acme" },
			[],
			"loaded",
			{ hasBundledDefault: false, isCustom: false },
		);
		expect(result.kind).toBe("missing");
	});

	it("calls a bundled preset with no chat provider terminal-only", () => {
		const result = resolveAgentDetail(
			{ presetId: "amp", command: "amp" },
			[],
			"loaded",
			bundled,
		);
		expect(result.kind).toBe("terminal-only");
		expect(result.showDetails).toBe(false);
	});

	it("stays unknown while the snapshot loads instead of claiming terminal-only", () => {
		const result = resolveAgentDetail(
			{ presetId: "amp", command: "amp" },
			[],
			"unknown",
			bundled,
		);
		expect(result.kind).toBe("unknown");
	});

	it("keeps built-in chat presets ready on a legacy host without panels", () => {
		const result = resolveAgentDetail(
			{ presetId: "claude", command: "claude" },
			[],
			"legacy",
			bundled,
		);
		expect(result.kind).toBe("ready");
		expect(result.provider?.source).toBe("builtin");
		expect(result.showDetails).toBe(false);
	});

	it("does not claim details for Muse a loaded host cannot run", () => {
		const result = resolveAgentDetail(museConfig, [], "loaded", bundled);
		expect(result.kind).toBe("terminal-only");
		expect(result.showDetails).toBe(false);
	});
});
