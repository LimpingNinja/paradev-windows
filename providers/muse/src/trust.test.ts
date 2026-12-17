import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import { nativeTrustDecision } from "./trust";

test("only the exact folder receives its saved Muse decision", () => {
	const home = realpathSync.native(mkdtempSync(join(tmpdir(), "muse-trust-")));
	try {
		const config = join(home, ".config");
		const repo = join(home, "repo");
		const nested = join(repo, "nested");
		mkdirSync(join(config, "muse"), { recursive: true });
		mkdirSync(nested, { recursive: true });
		const file = join(config, "muse", "trust.json");
		const projects = {
			[toNamespacedPath(repo)]: { decision: "trusted" },
			[toNamespacedPath(nested)]: { decision: "denied" },
		};
		writeFileSync(file, JSON.stringify({ schema_version: 1, projects }));
		expect(nativeTrustDecision(repo, "", home)).toBe("trusted");
		expect(nativeTrustDecision(nested, config)).toBe("denied");
		expect(nativeTrustDecision(home, config)).toBeUndefined();
		expect(nativeTrustDecision(repo, join(home, "other"))).toBeUndefined();
		const other = join(repo, "other");
		mkdirSync(other);
		expect(nativeTrustDecision(other, config)).toBeUndefined();
		writeFileSync(file, JSON.stringify({ schema_version: 2, projects }));
		expect(nativeTrustDecision(repo, config)).toBeUndefined();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
