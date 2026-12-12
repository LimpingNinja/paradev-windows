import { expect, test } from "bun:test";
import {
	getAgentModelListing,
	getAgentModelSupport,
} from "@superset/shared/agent-models";
import { withoutDefaultAlias } from "./catalog";

test("a runtime's own default alias is not listed as a model", () => {
	expect(
		withoutDefaultAlias([
			{ id: "default", label: "Default (recommended)" },
			{ id: "opus", label: "Opus" },
		]),
	).toEqual([{ id: "opus", label: "Opus" }]);
});
test("Muse can list models before choosing a project without opening an agent session", () => {
	expect(getAgentModelSupport("muse")?.models.map((m) => m.id)).toContain(
		"muse-wonder-full-1.0",
	);
	expect(getAgentModelListing("muse")).toEqual({ via: "native" });
});
