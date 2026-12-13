import { expect, test } from "bun:test";
import { defineEnv } from "./helpers";

test("empty CI secrets let renderer defaults apply without a build-time fallback", () => {
	expect(defineEnv("")).toBeUndefined();
	expect(defineEnv(undefined)).toBeUndefined();
});

test("explicit renderer values and fallbacks are serialized for Vite", () => {
	expect(defineEnv("", "https://relay.superset.sh")).toBe(
		'"https://relay.superset.sh"',
	);
	expect(defineEnv(undefined, "")).toBe('""');
	expect(defineEnv("https://custom.example", "https://relay.superset.sh")).toBe(
		'"https://custom.example"',
	);
});
