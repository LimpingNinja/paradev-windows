import { describe, expect, test } from "bun:test";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import type { ToolContext } from "../../context";
import { createHostClient } from "../../links";
import {
	type AgentProfileConfig,
	agentsProfiles,
	fetchAgentProfiles,
	toAgentProfilesResult,
} from "./profiles";

const CONFIG_A = "11111111-1111-4111-8111-111111111111";
const CONFIG_B = "22222222-2222-4222-8222-222222222222";
const CONFIG_C = "33333333-3333-4333-8333-333333333333";
const CONFIG_D = "44444444-4444-4444-8444-444444444444";

function provider(
	over: Partial<ProviderDescriptor> & { id: string },
): ProviderDescriptor {
	return {
		harness: `${over.id}-acp`,
		label: over.id,
		version: "1.0.0",
		description: "",
		publisher: "test",
		capabilities: ["chat", "terminal"],
		access: [],
		binary: over.id,
		source: "builtin",
		state: "ready",
		digest: "bundled",
		...over,
	};
}

function config(
	over: Partial<AgentProfileConfig> & { id: string },
): AgentProfileConfig {
	return {
		presetId: "preset-a",
		label: "Agent A",
		command: "secret-binary --token hidden",
		order: 0,
		...over,
	};
}

describe("agents_profiles mapping", () => {
	test("returns redacted chat choices keyed by config UUID", () => {
		const result = toAgentProfilesResult(
			[
				config({
					id: CONFIG_A,
					presetId: "preset-a",
					label: "Agent A (work)",
					order: 1,
				}),
				config({
					id: CONFIG_B,
					presetId: "preset-a",
					label: "Agent A",
					order: 0,
				}),
			],
			[
				provider({
					id: "preset-a",
					description: "Good for careful review.",
					startModes: {
						defaultModeId: "ask",
						modes: [
							{ id: "ask", label: "Ask", permissionLevel: "ask" },
							{ id: "full", label: "Full access" },
						],
					},
				}),
			],
		);
		expect(result.items).toEqual([
			{
				agent: CONFIG_B,
				label: "Agent A",
				presetId: "preset-a",
				isDefault: true,
				surfaces: ["chat", "terminal"],
				notes: "Good for careful review.",
				defaultModeId: "ask",
				modes: [
					{ id: "ask", label: "Ask", permissionLevel: "ask" },
					{ id: "full", label: "Full access" },
				],
			},
			{
				agent: CONFIG_A,
				label: "Agent A (work)",
				presetId: "preset-a",
				isDefault: false,
				surfaces: ["chat", "terminal"],
				notes: "Good for careful review.",
				defaultModeId: "ask",
				modes: [
					{ id: "ask", label: "Ask", permissionLevel: "ask" },
					{ id: "full", label: "Full access" },
				],
			},
		]);
		const serialized = JSON.stringify(result);
		expect(serialized).not.toContain("secret-binary");
		expect(serialized).not.toContain("hidden");
		expect(serialized).not.toContain('"command"');
		expect(serialized).not.toContain('"args"');
		expect(serialized).not.toContain('"env"');
	});

	test("never lists a terminal-only or unready agent as chat", () => {
		const result = toAgentProfilesResult(
			[
				config({ id: CONFIG_A, presetId: "term-only" }),
				config({ id: CONFIG_B, presetId: "signed-out" }),
				config({ id: CONFIG_C, presetId: "unknown-preset" }),
				config({ id: CONFIG_D, presetId: "preset-a" }),
			],
			[
				provider({ id: "term-only", capabilities: ["terminal"] }),
				provider({ id: "signed-out", state: "signed-out" }),
				provider({ id: "preset-a", capabilities: ["chat"] }),
			],
		);
		expect(result.items.map((item) => item.agent)).toEqual([CONFIG_D]);
		expect(result.items[0]?.surfaces).toEqual(["chat"]);
	});

	test("only infers supported custom aliases and keeps explicit installed presets", () => {
		const result = toAgentProfilesResult(
			[
				config({
					id: CONFIG_A,
					presetId: "custom",
					command: "C:/tools/claude.exe",
				}),
				config({ id: CONFIG_B, presetId: "custom", command: "opencode" }),
				config({ id: CONFIG_C, presetId: "custom", command: "acme-agent" }),
				config({ id: CONFIG_D, presetId: "acme-agent", command: "acme-agent" }),
			],
			[
				provider({ id: "claude" }),
				provider({ id: "opencode" }),
				provider({ id: "acme-agent", source: "installed" }),
			],
		);
		expect(result.items.map((item) => item.agent)).toEqual([
			CONFIG_A,
			CONFIG_D,
		]);
		expect(result.items[0]?.presetId).toBe("custom");
	});

	test("a hidden terminal default does not make the next chat row the default", () => {
		const result = toAgentProfilesResult(
			[
				config({
					id: CONFIG_A,
					presetId: "custom",
					command: "codex",
					order: 1,
				}),
				config({
					id: CONFIG_B,
					presetId: "custom",
					command: "my-shell",
					order: 0,
				}),
			],
			[provider({ id: "codex" })],
		);
		expect(result.items).toMatchObject([{ agent: CONFIG_A, isDefault: false }]);
	});

	test("caps notes and omits modes the provider does not declare", () => {
		const result = toAgentProfilesResult(
			[config({ id: CONFIG_A })],
			[provider({ id: "preset-a", description: "x".repeat(400) })],
		);
		expect(result.items[0]?.notes).toHaveLength(300);
		expect(result.items[0]?.modes).toBeUndefined();
		expect(result.items[0]?.defaultModeId).toBeUndefined();
	});

	test("registers the CLI path and requires a host", () => {
		expect(agentsProfiles.name).toBe("agents_profiles");
		expect(agentsProfiles.cli).toEqual(["agents", "profiles"]);
		expect(agentsProfiles.annotations.readOnlyHint).toBe(true);
		expect(() => agentsProfiles.input.parse({})).toThrow();
		expect(() => agentsProfiles.input.parse({ hostId: "" })).toThrow();
	});
});

describe("agents_profiles host query", () => {
	test("reads configs and providers from the selected host only", async () => {
		const calls: Array<[string, unknown]> = [];
		const host = createHostClient(async (procedure, _type, input) => {
			calls.push([procedure, input]);
			if (procedure === "settings.agentConfigs.list") {
				return [
					{
						...config({ id: CONFIG_A }),
						args: ["--secret"],
						env: { TOKEN: "hidden" },
					},
				];
			}
			if (procedure === "providers.list") {
				return {
					revision: "r1",
					canManage: false,
					providers: [provider({ id: "preset-a" })],
				};
			}
			throw new Error(`unexpected procedure ${procedure}`);
		});
		const result = await agentsProfiles.run(
			agentsProfiles.input.parse({ hostId: "host-1" }),
			{
				host: async (hostId: string) => {
					expect(hostId).toBe("host-1");
					return host;
				},
			} as unknown as ToolContext,
		);
		expect(calls.map(([procedure]) => procedure).sort()).toEqual([
			"providers.list",
			"settings.agentConfigs.list",
		]);
		expect(result.items.map((item) => item.agent)).toEqual([CONFIG_A]);
		expect(JSON.stringify(result)).not.toContain("hidden");
		expect(JSON.stringify(result)).not.toContain("--secret");
	});

	test("gives a useful error for an old host and hides other failures", async () => {
		await expect(
			fetchAgentProfiles({
				configs: async () => [],
				providers: async () => {
					throw new Error('No procedure found on path "providers.list"');
				},
			}),
		).rejects.toThrow(/too old for profile lookup/);
		const failure = fetchAgentProfiles({
			configs: async () => {
				throw new Error("db at C:/secret/host.db locked");
			},
			providers: async () => ({ providers: [] }),
		});
		await expect(failure).rejects.toThrow(
			"Could not list agent profiles on this host",
		);
		await expect(failure).rejects.not.toThrow(/secret/);
	});
});
