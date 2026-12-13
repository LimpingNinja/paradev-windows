import { describe, expect, test } from "bun:test";
import { startOptionId } from "./startOption";

describe("startOptionId for Devin Fusion", () => {
	test("a fused id matches only itself", () => {
		const fused = [
			{
				id: "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
				label: "Fusion (Claude Opus 5.5 Medium + SWE-2.1 Medium)",
			},
			{
				id: "fusion-claude-opus-5-5-medium-sidekick-swe-2-medium",
				label: "Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)",
			},
		];
		expect(
			startOptionId(
				fused,
				"fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium",
			),
		).toBe("fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium");
		expect(
			startOptionId(
				fused,
				"fusion-claude-opus-5-5-high-sidekick-swe-2-1-medium",
			),
		).toBeUndefined();
	});
});
