import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import {
	listMuseModelIds,
	MUSE_FALLBACK_MODELS,
	museCatalog,
	museEffortsForModel,
} from "./models";

describe("muse fallback models", () => {
	it("lists the curated models in the embedded order", () => {
		expect(MUSE_FALLBACK_MODELS.map((model) => model.id)).toEqual([
			"muse-wonder-1.0",
			"muse-wonder-full-1.0",
			"muse-ember-1.1",
			"muse-ember-1.0",
			"muse-spark-1.3",
			"muse-spark-1.2",
		]);
	});

	it("gates max effort to the models that take it", () => {
		expect(museEffortsForModel("muse-spark-1.2")).not.toContain("max");
		expect(museEffortsForModel("muse-spark-1.3")).toContain("max");
		expect(museEffortsForModel("some-live-model")).not.toContain("max");
	});
});

describe("listMuseModelIds", () => {
	it("parses, trims and dedupes `exec --list-models` output", async () => {
		const ids = await listMuseModelIds(
			tmpdir(),
			{ command: "muse" },
			async (command, args) => {
				expect([command, ...args]).toEqual(["muse", "exec", "--list-models"]);
				return {
					stdout:
						"muse-spark-1.3\n muse-wonder-1.0 \nmuse-spark-1.3\nnot a model!\n\n",
				};
			},
		);
		expect(ids).toEqual(["muse-spark-1.3", "muse-wonder-1.0"]);
	});
});

describe("museCatalog", () => {
	it("reports a live list with labels and gated efforts", async () => {
		const catalog = await museCatalog({
			command: "muse",
			cwd: tmpdir(),
			listModelIds: async () => ["muse-spark-1.3", "live-only-2.0"],
		});
		expect(catalog.availability).toBe("reported");
		expect(catalog.models.map((model) => model.id)).toEqual([
			"muse-spark-1.3",
			"live-only-2.0",
		]);
		expect(catalog.models[0]?.label).toBe("Muse Spark 1.3");
		expect(catalog.models[0]?.efforts?.map((effort) => effort.id)).toContain(
			"max",
		);
		expect(catalog.models[1]?.label).toBe("live-only-2.0");
	});

	it("falls back to bundled models on a successful empty result", async () => {
		const catalog = await museCatalog({
			command: "muse",
			cwd: tmpdir(),
			listModelIds: async () => [],
		});
		expect(catalog.availability).toBe("unknown");
		expect(catalog.models.map((model) => model.id)).toEqual(
			MUSE_FALLBACK_MODELS.map((model) => model.id),
		);
	});

	it("falls back to bundled models when discovery fails", async () => {
		const catalog = await museCatalog({
			command: "muse",
			cwd: tmpdir(),
			listModelIds: async () => {
				throw new Error("offline");
			},
		});
		expect(catalog.availability).toBe("unknown");
		expect(catalog.models.length).toBeGreaterThan(0);
	});
});
