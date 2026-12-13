import { expect, test } from "bun:test";
import {
	getAgentModelListing,
	getAgentModelSupport,
} from "@superset/shared/agent-models";
import { ModelCatalogCache } from "./cache";

test("Muse can list models before choosing a project without opening an agent session", () => {
	expect(getAgentModelSupport("muse")?.models.map((m) => m.id)).toContain(
		"muse-wonder-full-1.0",
	);
	expect(getAgentModelListing("muse")).toEqual({ via: "native" });
});

test("a failed muse discovery does not hide models when the picker reopens", async () => {
	const catalog = {
		availability: "reported" as const,
		models: [{ id: "muse-wonder-full-1.0", label: "Muse Wonder Full 1.0" }],
	};
	const cache = new ModelCatalogCache();
	await cache.get("muse", async () => ({
		availability: "unknown",
		models: [],
	}));
	expect(await cache.get("muse", async () => catalog)).toEqual(catalog);
});
