import { describe, expect, it } from "bun:test";
import { CANARY_APP_ID, getBuilderAppId, STABLE_APP_ID } from "./app-ids";

describe("getBuilderAppId", () => {
	it("returns the stable appId for a release version", () => {
		expect(getBuilderAppId("1.30.0")).toBe(STABLE_APP_ID);
	});

	it("returns the canary appId for a prerelease version", () => {
		expect(getBuilderAppId("1.30.0-canary.20261201")).toBe(CANARY_APP_ID);
	});
});
