import { describe, expect, it } from "bun:test";
import {
	buildAgentEffortArgs,
	buildAgentModelArgs,
	getAgentEfforts,
	getAgentModelListing,
	getAgentModelSupport,
} from "./agent-models";

describe("muse terminal models", () => {
	it("lists the curated models with a native listing", () => {
		expect(getAgentModelSupport("muse")?.models.map((m) => m.id)).toEqual([
			"muse-wonder-1.0",
			"muse-wonder-full-1.0",
			"muse-ember-1.1",
			"muse-ember-1.0",
			"muse-spark-1.3",
			"muse-spark-1.2",
		]);
		expect(getAgentModelListing("muse")).toEqual({ via: "native" });
		expect(buildAgentModelArgs("muse", "muse-spark-1.3")).toEqual([
			"--model",
			"muse-spark-1.3",
		]);
	});

	it("gates max effort to the models that take it", () => {
		expect(
			getAgentEfforts("muse", "muse-spark-1.2").map((e) => e.id),
		).not.toContain("max");
		expect(buildAgentEffortArgs("muse", "high", "muse-spark-1.3")).toEqual([
			"--reasoning-effort",
			"high",
		]);
	});
});
