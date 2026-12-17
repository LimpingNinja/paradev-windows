import { afterEach, describe, expect, test } from "bun:test";
import { withLocalHostService } from "../../../lib/host/test-helpers";
import modelsCommand, { displayAgentModels } from "./command";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

let modelsInput: Record<string, unknown> | undefined;

withLocalHostService("org-1", {
	"workspace.list": () => [{ id: WORKSPACE_ID }],
	"agents.models": (input) => {
		modelsInput = input;
		return {
			availability: "unknown",
			models: [
				{
					id: "model-a",
					label: "Model A",
					description: "not returned",
					efforts: [{ id: "high", label: "High" }],
				},
				{ id: "model-b", label: "Model B" },
			],
		};
	},
});

function invoke(options: Record<string, unknown> = {}) {
	return modelsCommand.run({
		ctx: {
			api: {},
			config: { organizationId: "org-1" },
			bearer: "bearer",
		} as never,
		args: {} as never,
		options: {
			workspace: WORKSPACE_ID,
			local: true,
			agent: "preset-a",
			...options,
		} as never,
		signal: new AbortController().signal,
	});
}

afterEach(() => {
	modelsInput = undefined;
});

describe("agents models", () => {
	test("maps CLI flags to the shared chat model query with JSON data", async () => {
		const result = (await invoke()) as { data: unknown; message?: string };

		expect(modelsInput).toEqual({
			agent: "preset-a",
			surface: "chat",
			workspaceId: WORKSPACE_ID,
		});
		expect(result.data).toEqual({
			agent: "preset-a",
			surface: "chat",
			availability: "unknown",
			models: [
				{
					id: "model-a",
					label: "Model A",
					efforts: [{ id: "high", label: "High" }],
				},
				{ id: "model-b", label: "Model B" },
			],
		});
		expect(result.message).toContain("host reported no catalog");
	});

	test("display shows availability, defaults and default efforts with no matches", () => {
		const text = displayAgentModels({
			agent: "preset-a",
			surface: "chat",
			availability: "reported",
			models: [],
			defaultModel: { id: "model-a", label: "Model A" },
			defaultEffort: { id: "low", label: "Low" },
			defaultEfforts: [
				{ id: "low", label: "Low" },
				{ id: "high", label: "High" },
			],
			query: "zzz",
			totalModels: 2,
			matchedModels: 0,
		});
		expect(text).toContain("Availability: reported");
		expect(text).toContain("Default model: model-a (Model A)");
		expect(text).toContain("Default effort: low (Low)");
		expect(text).toContain("Efforts for the default model: low, high");
		expect(text).toContain('Matched 0 of 2 models for "zzz"');
		expect(text).toContain("No models listed.");
	});

	test("display keeps the bundled list and empty default efforts distinct", () => {
		const text = displayAgentModels({
			agent: "preset-a",
			surface: "chat",
			availability: "unknown",
			models: [{ id: "model-a", label: "Model A", efforts: [] }],
			defaultEfforts: [],
		});
		expect(text).toContain("Availability: unknown (unverified bundled list");
		expect(text).toContain("Default model: not reported");
		expect(text).toContain("Efforts for the default model: none reported");
		expect(text).toContain("model-a");
		expect(text).not.toContain("host reports a catalog");
	});

	test("forwards the query filter to the shared mapping", async () => {
		const result = (await invoke({ query: "model-b" })) as {
			data: { models: unknown[]; matchedModels?: number };
		};

		expect(result.data.models).toEqual([{ id: "model-b", label: "Model B" }]);
		expect(result.data.matchedModels).toBe(1);
	});

	test("rejects an invalid workspace before any host query", async () => {
		await expect(invoke({ workspace: "not-a-uuid" })).rejects.toThrow(
			/Invalid workspaceId/,
		);
		expect(modelsInput).toBeUndefined();
	});
});
