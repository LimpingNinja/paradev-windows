import { describe, expect, test } from "bun:test";
import type { AgentModelCatalog } from "@superset/shared/agent-models";
import type { ToolContext } from "../../context";
import { createHostClient } from "../../links";
import { agentsModels, fetchAgentModels, toAgentModelsResult } from "./models";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const AGENT_ID = "preset-a";

const catalog: AgentModelCatalog = {
	availability: "reported",
	models: [
		{
			id: "model-a",
			label: "Model A",
			description: "not returned",
			group: "not returned",
			metadata: { provider: "not returned", contextWindow: 1 },
			efforts: [
				{ id: "low", label: "Low" },
				{ id: "high", label: "High", model: "model-a-high" },
			],
		},
		{ id: "model-b", label: "Model B" },
	],
	defaultModel: { id: "model-a", label: "Model A" },
	defaultEffort: { id: "low", label: "Low" },
	defaultEfforts: [{ id: "low", label: "Low" }],
};

describe("agents_models mapping", () => {
	test("keeps only allowlisted ids, labels, efforts and defaults", () => {
		const result = toAgentModelsResult(AGENT_ID, catalog);
		expect(result).toEqual({
			agent: AGENT_ID,
			surface: "chat",
			availability: "reported",
			models: [
				{
					id: "model-a",
					label: "Model A",
					efforts: [
						{ id: "low", label: "Low" },
						{ id: "high", label: "High", model: "model-a-high" },
					],
				},
				{ id: "model-b", label: "Model B" },
			],
			defaultModel: { id: "model-a", label: "Model A" },
			defaultEffort: { id: "low", label: "Low" },
			defaultEfforts: [{ id: "low", label: "Low" }],
		});
		expect(JSON.stringify(result)).not.toContain("not returned");
	});

	test("preserves unknown availability without asserting verification", () => {
		const result = toAgentModelsResult(AGENT_ID, {
			availability: "unknown",
			models: [{ id: "model-a", label: "Model A" }],
		});
		expect(result.availability).toBe("unknown");
		expect(result.defaultModel).toBeUndefined();
		expect(
			agentsModels.summary?.(result, { agent: AGENT_ID } as never),
		).toContain("host reported no catalog");
	});

	test("keeps an explicitly empty efforts list distinct from an omitted one", () => {
		const result = toAgentModelsResult(AGENT_ID, {
			availability: "reported",
			models: [
				{ id: "model-a", label: "Model A", efforts: [] },
				{ id: "model-b", label: "Model B" },
			],
			defaultEfforts: [],
		});
		expect(result.models).toEqual([
			{ id: "model-a", label: "Model A", efforts: [] },
			{ id: "model-b", label: "Model B" },
		]);
		expect(result.defaultEfforts).toEqual([]);
	});

	test("filters by query and keeps catalog-wide defaults unchanged", () => {
		const unfiltered = toAgentModelsResult(AGENT_ID, catalog);
		const filtered = toAgentModelsResult(AGENT_ID, catalog, "MODEL-B");
		expect(filtered.models).toEqual([{ id: "model-b", label: "Model B" }]);
		expect(filtered.totalModels).toBe(2);
		expect(filtered.matchedModels).toBe(1);
		expect(filtered.query).toBe("MODEL-B");
		expect(filtered.defaultModel).toEqual(unfiltered.defaultModel);
		expect(filtered.defaultEffort).toEqual(unfiltered.defaultEffort);
		expect(filtered.defaultEfforts).toEqual(unfiltered.defaultEfforts);
	});

	test("registers the CLI path and rejects invalid input", () => {
		expect(agentsModels.name).toBe("agents_models");
		expect(agentsModels.cli).toEqual(["agents", "models"]);
		expect(agentsModels.annotations.readOnlyHint).toBe(true);
		expect(agentsModels.annotations.openWorldHint).toBe(true);
		expect(() =>
			agentsModels.input.parse({ workspaceId: "not-a-uuid", agent: AGENT_ID }),
		).toThrow();
		expect(() =>
			agentsModels.input.parse({ workspaceId: WORKSPACE_ID, agent: " " }),
		).toThrow();
		expect(() =>
			agentsModels.input.parse({
				workspaceId: WORKSPACE_ID,
				agent: AGENT_ID,
				query: "",
			}),
		).toThrow();
	});
});

describe("agents_models host query", () => {
	test("queries agents.models for chat in the given workspace only", async () => {
		const calls: Array<[string, unknown]> = [];
		const host = createHostClient(async (procedure, _type, input) => {
			calls.push([procedure, input]);
			return catalog;
		});
		const result = await agentsModels.run(
			agentsModels.input.parse({
				hostId: "host-1",
				workspaceId: WORKSPACE_ID,
				agent: AGENT_ID,
			}),
			{
				workspaceHost: async (workspaceId: string, hostId?: string) => {
					expect(workspaceId).toBe(WORKSPACE_ID);
					expect(hostId).toBe("host-1");
					return host;
				},
			} as unknown as ToolContext,
		);
		expect(calls).toEqual([
			[
				"agents.models",
				{ agent: AGENT_ID, surface: "chat", workspaceId: WORKSPACE_ID },
			],
		]);
		expect(result.models).toHaveLength(2);
	});

	test("gives a useful error for an old host without agents.models", async () => {
		await expect(
			fetchAgentModels(
				async () => {
					throw new Error('No procedure found on path "agents.models"');
				},
				{ workspaceId: WORKSPACE_ID, agent: AGENT_ID },
			),
		).rejects.toThrow(/too old for model lookup/);
	});

	test("does not forward host error text or connection details", async () => {
		const failure = fetchAgentModels(
			async () => {
				throw new Error("connect http://10.0.0.9:6767 failed for config-9");
			},
			{ workspaceId: WORKSPACE_ID, agent: AGENT_ID },
		);
		await expect(failure).rejects.toThrow(
			`Could not list models for agent ${AGENT_ID}`,
		);
		await expect(failure).rejects.not.toThrow(/10\.0\.0\.9|config-9/);
	});
});
