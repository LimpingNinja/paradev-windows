import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, toNamespacedPath } from "node:path";
import { z } from "zod";

const trustStore = z.object({
	schema_version: z.literal(1),
	projects: z.record(z.string(), z.object({ decision: z.string() })),
});

function folderKey(path: string) {
	return process.platform === "win32"
		? toNamespacedPath(normalize(path)).toLowerCase()
		: normalize(path);
}

export type NativeTrustDecision = "trusted" | "denied";

export function nativeTrustDecision(
	cwd: string,
	configHome = process.env.XDG_CONFIG_HOME,
	home = homedir(),
): NativeTrustDecision | undefined {
	const config =
		configHome && isAbsolute(configHome) ? configHome : join(home, ".config");
	try {
		const file = join(config, "muse", "trust.json");
		const { projects } = trustStore.parse(
			JSON.parse(readFileSync(file, "utf8")),
		);
		const target = folderKey(realpathSync.native(cwd));
		for (const [root, entry] of Object.entries(projects)) {
			if (isAbsolute(root) && folderKey(root) === target)
				return entry.decision === "trusted" ? "trusted" : "denied";
		}
	} catch {
		return undefined;
	}
}
