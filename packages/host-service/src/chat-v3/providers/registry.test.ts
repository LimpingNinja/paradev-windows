import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InstalledProvider } from "@superset/agent-setup";
import { FakeHarness } from "@superset/chat-runtime";
import { providerManifestSchema } from "@superset/shared/chat-providers";
import { ProviderRegistry } from "./registry";

function entry(
	id = "example.studio",
	digest = "v1",
	enabled = true,
	harness = "example-worker",
): InstalledProvider {
	return {
		manifest: providerManifestSchema.parse({
			format: 1,
			api: 1,
			id,
			harness,
			version: "1.0.0",
			label: "Example",
			description: "Testing",
			publisher: "example",
			binary: "example",
			capabilities: ["chat"],
			access: ["process"],
			engine: { kind: "worker", entry: "worker.mjs" },
		}),
		digest,
		enabled,
		directory: "unused",
	};
}
test("install, replace and remove publish factories to a live registry without changing bound sessions", () => {
	const registry = new ProviderRegistry();
	const builtin = () => new FakeHarness({ turns: [] });
	const launched: string[] = [];
	const live = registry.bind(new Map([["codex-acp", builtin]]), (p) => () => {
		launched.push(p.digest);
		return new FakeHarness({ turns: [] });
	});
	const p = entry();
	registry.apply([], [p]);
	expect(live.has(p.manifest.harness)).toBe(false);
	expect(
		registry.snapshot.providers.find((d) => d.id === p.manifest.id)?.state,
	).toBe("available");
	registry.apply([p], []);
	const first = live.get(p.manifest.harness);
	expect(first).toBeDefined();
	const options = {
		scopeId: "s",
		sessionId: "t",
		cwd: "w",
		harness: p.manifest.harness,
	};
	registry.apply([entry(p.manifest.id, "v2")], []);
	first?.(options);
	live.get(p.manifest.harness)?.(options);
	expect(launched).toEqual(["v1", "v2"]);
	registry.apply([entry(p.manifest.id, "v2", false)], []);
	expect(live.has(p.manifest.harness)).toBe(false);
	registry.apply([], []);
	expect(
		registry.snapshot.providers.find((d) => d.id === p.manifest.id)?.state,
	).toBe("unavailable");
	expect(live.get("codex-acp")).toBe(builtin);
});
test("external packages cannot shadow a built-in by agent or harness", () => {
	const registry = new ProviderRegistry();
	registry.apply(
		[
			entry("codex"),
			entry("x", "v1", true, "claude-acp"),
			entry("someone", "v1", true, "codex"),
		],
		[],
	);
	expect(registry.active.size).toBe(0);
	expect(registry.snapshot.providers.map((p) => p.id)).toEqual(
		expect.arrayContaining([
			"claude",
			"codex",
			"opencode",
			"pi",
			"pdev",
			"agy",
		]),
	);
});
test("runtime descriptors never expose the adapter directory or arbitrary login arguments", () => {
	const p = entry();
	p.manifest.loginArgs = ["login", "a string with spaces"];
	const r = new ProviderRegistry();
	r.apply([p], []);
	const d = r.snapshot.providers.find((i) => i.id === p.manifest.id);
	expect(d?.signInCommand).toBeUndefined();
	expect(d).not.toHaveProperty("directory");
	expect(d).not.toHaveProperty("engine");
});
test("an inactive descriptor survives restart without package internals", () => {
	const dir = mkdtempSync(join(tmpdir(), "provider-inactive-"));
	const file = join(dir, "inactive.json");
	try {
		const first = new ProviderRegistry({ inactiveFile: file });
		first.apply([entry()], []);
		first.apply([], []);
		const restarted = new ProviderRegistry({ inactiveFile: file });
		restarted.apply([], []);
		const d = restarted.snapshot.providers.find(
			(p) => p.id === "example.studio",
		);
		expect(d?.state).toBe("unavailable");
		expect(d?.label).toBe("Example");
		expect(d?.harness).toBe("example-worker");
		expect(d).not.toHaveProperty("directory");
		expect(d).not.toHaveProperty("engine");
		expect(restarted.active.size).toBe(0);
		const stored = readFileSync(file, "utf8");
		expect(stored).not.toContain("unused");
		expect(stored).not.toContain("engine");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
test("a missing vendor CLI is unavailable and never published for launch", () => {
	const acp: InstalledProvider = {
		...entry("acp.example", "v1", true, "acp-example"),
		manifest: providerManifestSchema.parse({
			format: 1,
			api: 1,
			id: "acp.example",
			harness: "acp-example",
			version: "1.0.0",
			label: "ACP Example",
			description: "Testing",
			publisher: "example",
			binary: "definitely-missing-binary-xyz",
			capabilities: ["chat"],
			access: ["process"],
			engine: { kind: "acp", args: ["acp"] },
		}),
	};
	const r = new ProviderRegistry();
	r.apply([acp, entry()], []);
	const acpDescriptor = r.snapshot.providers.find(
		(p) => p.id === "acp.example",
	);
	expect(acpDescriptor?.state).toBe("unavailable");
	expect(acpDescriptor?.detail).toContain("was not found");
	expect(r.active.has("acp-example")).toBe(false);
	expect(
		r.snapshot.providers.find((p) => p.id === "example.studio")?.state,
	).toBe("ready");
	expect(r.active.has("example-worker")).toBe(true);
});
test("a batch-only CLI is unavailable with a batch-specific reason, never ready", () => {
	const acp: InstalledProvider = {
		...entry("acp.batch", "v1", true, "acp-batch"),
		manifest: providerManifestSchema.parse({
			format: 1,
			api: 1,
			id: "acp.batch",
			harness: "acp-batch",
			version: "1.0.0",
			label: "Batch",
			description: "Testing",
			publisher: "example",
			binary: "batchy",
			capabilities: ["chat"],
			access: ["process"],
			engine: { kind: "acp", args: ["acp"] },
		}),
	};
	const r = new ProviderRegistry({ cliPresence: () => "unsupported" });
	r.apply([acp], []);
	const d = r.snapshot.providers.find((p) => p.id === "acp.batch");
	expect(d?.state).toBe("unavailable");
	expect(d?.detail).toContain("batch file");
	expect(r.active.has("acp-batch")).toBe(false);
});
test("terminal metadata parses additively and reaches the descriptor", () => {
	const pkg: InstalledProvider = {
		...entry("term.example", "v1", true, "term-worker"),
		manifest: providerManifestSchema.parse({
			format: 1,
			api: 1,
			id: "term.example",
			harness: "term-worker",
			version: "1.0.0",
			label: "Term",
			description: "Testing",
			publisher: "example",
			binary: "term",
			capabilities: ["chat", "terminal"],
			access: ["process"],
			engine: { kind: "worker", entry: "worker.mjs" },
			terminal: {
				args: [],
				modelFlag: "--model",
				effortFlag: null,
				modeFlag: "--mode",
				modes: [{ id: "plan", label: "Plan", value: "plan" }],
				requiresModel: true,
			},
		}),
	};
	const r = new ProviderRegistry();
	r.apply([pkg], []);
	const d = r.snapshot.providers.find((p) => p.id === "term.example");
	expect(d?.terminal?.modelFlag).toBe("--model");
	expect(d?.terminal?.effortFlag).toBeNull();
	expect(d?.terminal?.modes?.[0]?.id).toBe("plan");
	expect(d?.terminal?.requiresModel).toBe(true);
});
test("host snapshots and caches are independent", () => {
	const a = new ProviderRegistry(),
		b = new ProviderRegistry();
	expect(a.apply([entry()], [])).toBe(true);
	expect(a.apply([entry()], [])).toBe(false);
	expect(b.active.size).toBe(0);
	expect(b.snapshot.revision).not.toEqual(a.snapshot.revision);
});
