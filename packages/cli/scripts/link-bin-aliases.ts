import {
	copyFileSync,
	linkSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { CLI_BIN_ALIASES } from "../src/lib/bin-aliases";

/**
 * Relative links, so the tarball, install.sh, Homebrew and `superset update`
 * all carry them. Windows has no reliable symlink privilege, so its alias is a
 * hard link to superset.exe (a copy when the filesystem refuses).
 */
export function linkBinAliases(
	binDir: string,
	platform: NodeJS.Platform = process.platform,
): void {
	const windows = platform === "win32";
	const source = join(binDir, windows ? "superset.exe" : "superset");
	for (const alias of CLI_BIN_ALIASES) {
		const linkPath = join(binDir, windows ? `${alias}.exe` : alias);
		rmSync(linkPath, { force: true });
		if (!windows) {
			symlinkSync("superset", linkPath);
			continue;
		}
		try {
			linkSync(source, linkPath);
		} catch {
			copyFileSync(source, linkPath);
		}
	}
}
