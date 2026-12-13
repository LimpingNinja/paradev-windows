import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkBinAliases } from "./link-bin-aliases";

describe("linkBinAliases", () => {
	const binDir = mkdtempSync(join(tmpdir(), "superset-bin-"));
	afterAll(() => rmSync(binDir, { recursive: true, force: true }));

	it("links paradev to the superset binary, and relinks on a rebuild", () => {
		const windows = process.platform === "win32";
		const source = join(binDir, windows ? "superset.exe" : "superset");
		const alias = join(binDir, windows ? "paradev.exe" : "paradev");
		writeFileSync(source, "binary");
		linkBinAliases(binDir);
		linkBinAliases(binDir);
		expect(readFileSync(alias, "utf8")).toBe("binary");
		if (!windows) expect(realpathSync(alias)).toBe(realpathSync(source));
	});

	it("uses superset.exe as the Windows alias source", () => {
		const winDir = mkdtempSync(join(tmpdir(), "superset-bin-win-"));
		try {
			writeFileSync(join(winDir, "superset.exe"), "binary");
			linkBinAliases(winDir, "win32");
			expect(readFileSync(join(winDir, "paradev.exe"), "utf8")).toBe(
				"binary",
			);
		} finally {
			rmSync(winDir, { recursive: true, force: true });
		}
	});
});
