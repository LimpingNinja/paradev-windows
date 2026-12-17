import { describe, expect, test } from "bun:test";
import { withLocalHostService } from "../../../lib/host/test-helpers";
import profilesCommand, { displayAgentProfiles } from "./command";

const CONFIG_A = "11111111-1111-4111-8111-111111111111";
const CONFIG_B = "22222222-2222-4222-8222-222222222222";

withLocalHostService("org-1", {
	"settings.agentConfigs.list": () => [
		{
			id: CONFIG_A,
			presetId: "preset-a",
			iconId: null,
			label: "Agent A",
			command: "secret-binary",
			args: ["--secret"],
			promptTransport: "argv",
			promptArgs: [],
			resumeArgs: [],
			forkArgs: [],
			env: { TOKEN: "hidden" },
			order: 0,
		},
		{
			id: CONFIG_B,
			presetId: "term-only",
			iconId: null,
			label: "Console only",
			command: "shell-tool",
			args: [],
			promptTransport: "argv",
			promptArgs: [],
			resumeArgs: [],
			forkArgs: [],
			env: {},
			order: 1,
		},
	],
	"providers.list": () => ({
		revision: "r1",
		canManage: false,
		providers: [
			{
				id: "preset-a",
				harness: "preset-a-acp",
				label: "Agent A",
				version: "1.0.0",
				description: "Careful reviewer.",
				publisher: "test",
				capabilities: ["chat"],
				access: [],
				binary: "preset-a",
				source: "builtin",
				state: "ready",
				digest: "bundled",
				startModes: {
					defaultModeId: "ask",
					modes: [{ id: "ask", label: "Ask" }],
				},
			},
			{
				id: "term-only",
				harness: "term-only",
				label: "Console only",
				version: "1.0.0",
				description: "",
				publisher: "test",
				capabilities: ["terminal"],
				access: [],
				binary: "shell-tool",
				source: "builtin",
				state: "ready",
				digest: "bundled",
			},
		],
	}),
});

function invoke(options: Record<string, unknown> = {}) {
	return profilesCommand.run({
		ctx: {
			api: {},
			config: { organizationId: "org-1" },
			bearer: "bearer",
		} as never,
		args: {} as never,
		options: { local: true, ...options } as never,
		signal: new AbortController().signal,
	});
}

describe("agents profiles", () => {
	test("lists redacted chat profiles for the local host", async () => {
		const result = (await invoke()) as { data: unknown; message?: string };

		expect(result.data).toEqual({
			items: [
				{
					agent: CONFIG_A,
					label: "Agent A",
					presetId: "preset-a",
					isDefault: true,
					surfaces: ["chat"],
					notes: "Careful reviewer.",
					defaultModeId: "ask",
					modes: [{ id: "ask", label: "Ask" }],
				},
			],
		});
		expect(result.message).toBe("1 chat agent profiles");
		expect(JSON.stringify(result.data)).not.toContain("secret");
		expect(JSON.stringify(result.data)).not.toContain("hidden");
	});

	test("display shows launch choices without commands", () => {
		const text = displayAgentProfiles({
			items: [
				{
					agent: CONFIG_A,
					label: "Agent A",
					presetId: "preset-a",
					isDefault: true,
					surfaces: ["chat", "terminal"],
					modes: [{ id: "ask", label: "Ask" }],
				},
			],
		});
		expect(text).toContain("Agent A");
		expect(text).toContain(CONFIG_A);
		expect(text).toContain("ask");
		expect(displayAgentProfiles({ items: [] })).toContain(
			"No chat agent profiles",
		);
	});

	test("requires a host target", async () => {
		await expect(invoke({ local: undefined })).rejects.toThrow(
			/Target host required/,
		);
	});
});
