import { describe, expect, it } from "bun:test";
import { isCatalogExpired, validateCatalogUrl } from "./catalogUrl";

describe("validateCatalogUrl", () => {
	it("accepts a signed catalog address over HTTPS", () => {
		expect(
			validateCatalogUrl(" https://catalog.example.com/providers.json "),
		).toEqual({
			ok: true,
			url: "https://catalog.example.com/providers.json",
		});
	});

	it("rejects empty, malformed and non-HTTPS addresses", () => {
		expect(validateCatalogUrl("")).toEqual({ ok: false, error: "empty" });
		expect(validateCatalogUrl("not a url")).toEqual({
			ok: false,
			error: "invalid",
		});
		expect(
			validateCatalogUrl("http://catalog.example.com/providers.json"),
		).toEqual({
			ok: false,
			error: "not-https",
		});
	});
});

describe("isCatalogExpired", () => {
	it("marks a past expiry as expired and a future one as current", () => {
		const now = new Date("2030-01-01T00:00:00.000Z");
		expect(isCatalogExpired("2029-01-01T00:00:00.000Z", now)).toBe(true);
		expect(isCatalogExpired("2031-01-01T00:00:00.000Z", now)).toBe(false);
		expect(isCatalogExpired("not-a-date", now)).toBe(false);
	});
});
