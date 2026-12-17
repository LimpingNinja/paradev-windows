import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProviderStoreError } from "@superset/agent-setup";
import { CLIError } from "@superset/cli-framework";
import {
	activeDigest,
	expectedActiveOf,
	homeOf,
	providerRow,
	runStore,
} from "./shared";

describe("providers shared helpers", () => {
	test("homeOf passes an explicit home and drops an empty one", () => {
		expect(homeOf({ home: "C:\\home" })).toBe("C:\\home");
		expect(homeOf({ home: "" })).toBeUndefined();
		expect(homeOf({})).toBeUndefined();
	});

	test("expectedActiveOf maps the consent options to the store field", () => {
		expect(expectedActiveOf({})).toBeUndefined();
		expect(expectedActiveOf({ expectedActive: "sha256:abc" })).toBe(
			"sha256:abc",
		);
		expect(expectedActiveOf({ expectedNone: true })).toBeNull();
		expect(() =>
			expectedActiveOf({ expectedActive: "sha256:abc", expectedNone: true }),
		).toThrow("only one");
	});

	test("providerRow carries the digest a user reviews before install", () => {
		const row = providerRow(
			{
				manifest: {
					id: "example.studio",
					label: "Example",
					version: "1.0.0",
					publisher: "example",
					harness: "example-studio",
				},
				directory: "/tmp/example",
				digest: `sha256:${"a".repeat(64)}`,
				enabled: false,
			} as never,
			"staged",
		);
		expect(row).toMatchObject({
			id: "example.studio",
			status: "staged",
			digest: `sha256:${"a".repeat(64)}`,
		});
	});

	test("runStore turns a store refusal into a CLI error with its message", async () => {
		await expect(
			runStore(() => {
				throw new ProviderStoreError("untrusted", "Not signed.");
			}),
		).rejects.toBeInstanceOf(CLIError);
		await expect(runStore(() => 42)).resolves.toBe(42);
	});

	test("activeDigest names the fix when nothing is installed", () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "providers-cli-"));
		try {
			expect(() => activeDigest("example.studio", home)).toThrow(
				"is not installed",
			);
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	});
});
