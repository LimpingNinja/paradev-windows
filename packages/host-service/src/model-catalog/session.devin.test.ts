import { expect, test } from "bun:test";
import { sessionModelCatalog } from "./session";

test("Devin offers fallback models until the live session reports options", () => {
	const catalog = sessionModelCatalog(
		{
			scopeId: "workspace",
			harness: "devin-acp",
			state: {
				harness: "devin-acp",
				status: "idle" as const,
				configOptions: [
					{ id: "model", label: "Model", category: "model", options: [] },
				],
			},
		},
		"workspace",
	);
	expect(catalog?.availability).toBe("unknown");
	expect(catalog?.models.map((m) => m.id)).toContain("swe-2-1-medium");
});
