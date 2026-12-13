import { expect, test } from "bun:test";
import { buildAgentModelArgs } from "@superset/shared/agent-models";
import { mergeDevinCatalog } from "./devin";

const base = { id: "swe-2-1-medium", label: "SWE-2.1 Medium" };
const acp = {
	models: [base],
	defaultModel: base,
	defaultEffort: { id: "high", label: "High" },
};
const listing = JSON.stringify({
	families: [
		{
			family_label: "SWE-2.1",
			variants: [
				{
					model_uid: "swe-2-1-medium",
					label: "SWE-2.1 Medium",
					max_context_tokens: 262144,
				},
				{ model_uid: "swe-2-1-high", label: "SWE-2.1 High" },
				{
					model_uid: "swe-2-1-high-lightning",
					label: "SWE-2.1 Ultrafast High",
				},
			],
		},
	],
});

test("Devin chat offers ACP ids and sends thinking levels separately", () => {
	const chat = mergeDevinCatalog("chat", acp, listing);
	expect(chat.defaultModel).toEqual({ id: base.id, label: "SWE-2.1" });
	expect(chat.defaultEffort).toEqual(acp.defaultEffort);
	expect(chat.models.map((m) => m.id)).toEqual([base.id]);
	expect(chat.models[0]?.metadata?.contextWindow).toBe(262144);
	expect(chat.models[0]?.efforts).toEqual([
		{ id: "medium", label: "Medium" },
		{ id: "high", label: "High" },
	]);
});
test("Devin terminal effort selects a CLI id without changing speed", () => {
	const terminal = mergeDevinCatalog("terminal", acp, listing);
	expect(terminal.models.map((m) => m.id)).toEqual([
		base.id,
		"swe-2-1-high-lightning",
	]);
	expect(
		buildAgentModelArgs("devin", base.id, "high", terminal.models[0]?.efforts),
	).toEqual(["--model", "swe-2-1-high"]);
});
const pair = (lead: string, sidekick: string) =>
	`fusion-claude-opus-5-5-${lead}-sidekick-${sidekick}`;
const fusionListing = JSON.stringify({
	families: [
		{
			family_label: "Fusion",
			variants: [
				{
					model_uid: pair("medium", "swe-2-medium"),
					label: "Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)",
				},
				{
					model_uid: pair("low", "swe-2-medium"),
					label: "Fusion (Claude Opus 5.5 Low + SWE-2 Medium)",
				},
				{
					model_uid: pair("high", "swe-2-medium"),
					label: "Fusion (Claude Opus 5.5 High + SWE-2 Medium)",
				},
				{
					model_uid: pair("high", "swe-2-high"),
					label: "Fusion (Claude Opus 5.5 High + SWE-2 High)",
				},
			],
		},
	],
});
test("Devin Fusion terminal sends the exact pair id for an effort", () => {
	const models = mergeDevinCatalog("terminal", undefined, fusionListing).models;
	expect(models).toHaveLength(2);
	expect(models[0]?.efforts?.map((e) => e.id)).toEqual([
		"low",
		"medium",
		"high",
	]);
	expect(
		buildAgentModelArgs("devin", models[0]?.id, "high", models[0]?.efforts),
	).toEqual(["--model", pair("high", "swe-2-medium")]);
});
test("Devin Fusion chat keeps only ACP pair ids with ACP effort levels", () => {
	const leaf = pair("medium", "swe-2-medium");
	const chat = mergeDevinCatalog(
		"chat",
		{
			models: [{ id: leaf, label: "Fusion (Claude Opus 5.5 + SWE-2 Medium)" }],
			defaultEfforts: [
				{ id: "low", label: "Low" },
				{ id: "medium", label: "Medium" },
				{ id: "high", label: "High" },
			],
		},
		fusionListing,
	);
	expect(chat.models.map((m) => m.id)).toEqual([leaf]);
	expect(chat.models[0]?.efforts).toEqual([
		{ id: "low", label: "Low" },
		{ id: "medium", label: "Medium" },
		{ id: "high", label: "High" },
	]);
});
test("Devin chat retries empty ACP results even when the terminal listing succeeds", () => {
	const result = mergeDevinCatalog("chat", { models: [] }, listing);
	expect(result.availability).toBe("unknown");
	expect(result.models.map((m) => m.id)).toContain(base.id);
	expect(result.models.map((m) => m.id)).not.toContain("swe-2-1-high");
});
test("A failed Devin CLI listing preserves the active ACP catalog", () => {
	expect(mergeDevinCatalog("chat", acp, "invalid")).toEqual({
		...acp,
		availability: "reported",
	});
});
