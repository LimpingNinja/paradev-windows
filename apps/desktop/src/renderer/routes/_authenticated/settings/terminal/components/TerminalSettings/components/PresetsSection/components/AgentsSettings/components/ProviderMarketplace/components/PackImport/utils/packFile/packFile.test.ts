import { describe, expect, it } from "bun:test";
import {
	canStagePack,
	MAX_PACK_FILE_BYTES,
	type PackTrust,
	validatePackFile,
} from "./packFile";

describe("validatePackFile", () => {
	it("accepts a local .pack.json file within the size limit", () => {
		expect(
			validatePackFile({ name: "muse-1.0.0.pack.json", size: 2048 }),
		).toEqual({ ok: true });
		expect(
			validatePackFile({ name: "DEVIN.PACK.JSON", size: MAX_PACK_FILE_BYTES }),
		).toEqual({ ok: true });
	});

	it("rejects missing, wrongly named and oversized files", () => {
		expect(validatePackFile(null)).toEqual({ ok: false, error: "empty" });
		expect(validatePackFile({ name: "muse.zip", size: 10 })).toEqual({
			ok: false,
			error: "extension",
		});
		expect(validatePackFile({ name: "muse.json", size: 10 })).toEqual({
			ok: false,
			error: "extension",
		});
		expect(
			validatePackFile({
				name: "muse.pack.json",
				size: MAX_PACK_FILE_BYTES + 1,
			}),
		).toEqual({ ok: false, error: "too-large" });
		expect(validatePackFile({ name: "muse.pack.json", size: 0 })).toEqual({
			ok: false,
			error: "empty",
		});
	});
});

describe("canStagePack", () => {
	const preview = (trust: PackTrust) => ({ trust });

	it("requires deliberate trust before an unsigned pack can stage", () => {
		expect(canStagePack(preview("unsigned"), false)).toBe(false);
		expect(canStagePack(preview("unsigned"), true)).toBe(true);
	});

	it("stages a pack signed by a held key without extra trust", () => {
		expect(canStagePack(preview("trusted"), false)).toBe(true);
	});

	it("never stages a signed pack from an unheld key or with no preview", () => {
		expect(canStagePack(preview("untrusted-signed"), true)).toBe(false);
		expect(canStagePack(null, true)).toBe(false);
	});
});
