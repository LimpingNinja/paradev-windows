import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { providerManifestSchema } from "@superset/shared/chat-providers";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import devin from "../../../../../providers/devin/provider.json";
import muse from "../../../../../providers/muse/provider.json";
import type { HostDb } from "../../db";
import * as schema from "../../db/schema";
import { providerCatalogToAgentCatalog } from "../../model-catalog/provider-models";
import { recordTerminalCatalog } from "../../model-catalog/reported";
import { resolveHostAgentConfig } from "../../terminal-agents/agent-config";
import { buildTerminalAgentLaunch } from "../../trpc/router/agents/agents";
import { reconcileProviderConfigs } from "../../trpc/router/settings/agent-configs";
import { describe as describeProvider } from "./registry";

function installed(raw: unknown) {
	return describeProvider(
		{
			manifest: providerManifestSchema.parse(raw),
			directory: "",
			digest: "fixture",
			enabled: true,
		},
		"installed",
	);
}

function hostDb(sqlite: Database) {
	const db = drizzle(sqlite, { schema });
	migrate(db, {
		migrationsFolder: resolve(import.meta.dir, "../../../drizzle"),
	});
	return db as unknown as HostDb;
}

test("an installed terminal manifest supplies the launch profile", () => {
	using sqlite = new Database(":memory:");
	const db = hostDb(sqlite);
	const provider = installed({
		...muse,
		id: "fixture.studio",
		harness: "studio-worker",
		binary: "studio",
		terminal: {
			args: ["--profile", "workspace profile"],
			promptTransport: "stdin",
			promptArgs: ["print"],
			resumeArgs: ["load"],
			forkArgs: ["branch", "{sessionId}"],
			env: { STUDIO_ACCOUNT: "fixture" },
		},
	});
	reconcileProviderConfigs(db, [provider]);
	expect(resolveHostAgentConfig(db, provider.id)).toMatchObject({
		command: "studio",
		args: ["--profile", "workspace profile"],
		promptTransport: "stdin",
		promptArgs: ["print"],
		resumeArgs: ["load"],
		forkArgs: ["branch", "{sessionId}"],
		env: { STUDIO_ACCOUNT: "fixture" },
	});
});

test("Muse passes the chosen model and reasoning effort to the terminal", () => {
	using sqlite = new Database(":memory:");
	const db = hostDb(sqlite);
	const provider = installed(muse);
	reconcileProviderConfigs(db, [provider]);
	const input = {
		workspaceId: "workspace",
		agent: provider.id,
		prompt: "",
		model: "muse-wonder-1.0",
		effort: "max",
	};
	expect(buildTerminalAgentLaunch(db, input, [provider]).fullCommand).toBe(
		"muse --model muse-wonder-1.0 --reasoning-effort max",
	);
	expect(() =>
		buildTerminalAgentLaunch(db, { ...input, model: "muse-spark-1.2" }, [
			provider,
		]),
	).toThrow('Unsupported reasoning effort "max"');
});

test("Devin launches the exact reported Fusion variant and resumes with its native session ID", async () => {
	using sqlite = new Database(":memory:");
	const db = hostDb(sqlite);
	const provider = installed(devin);
	reconcileProviderConfigs(db, [provider]);
	const config = resolveHostAgentConfig(db, provider.id);
	if (!config) throw new Error("Missing Devin terminal profile");
	const model = "fusion-claude-opus-5-5-medium-sidekick-swe-2-1-medium";
	const sibling = "fusion-claude-opus-5-5-high-sidekick-swe-2-1-medium";
	const devinModelsPath: string = "../../../../../providers/devin/src/models";
	const { mergeDevinCatalog } = (await import(devinModelsPath)) as {
		mergeDevinCatalog: (
			surface: "chat" | "terminal",
			acp: undefined,
			output: string,
		) => Parameters<typeof providerCatalogToAgentCatalog>[0];
	};
	const catalog = mergeDevinCatalog(
		"terminal",
		undefined,
		JSON.stringify({
			families: [
				{
					variants: [
						{
							model_uid: model,
							label: "Fusion (Claude Opus 5.5 Medium + SWE-2.1 Medium)",
						},
						{
							model_uid: sibling,
							label: "Fusion (Claude Opus 5.5 High + SWE-2.1 Medium)",
						},
					],
				},
			],
		}),
	);
	recordTerminalCatalog(db, config.id, providerCatalogToAgentCatalog(catalog));
	const input = {
		workspaceId: "workspace",
		agent: config.id,
		prompt: "continue here",
		model,
		effort: "high",
		resumeSessionId: "native-session",
	};
	expect(buildTerminalAgentLaunch(db, input, [provider]).fullCommand).toBe(
		`devin --permission-mode dangerous --model ${sibling} --resume native-session -- 'continue here'`,
	);
	expect(() =>
		buildTerminalAgentLaunch(db, { ...input, effort: "max" }, [provider]),
	).toThrow('Unsupported reasoning effort "max"');

	expect(
		buildTerminalAgentLaunch(db, { ...input, mode: "bypass" }, [provider])
			.fullCommand,
	).toBe(
		`devin --model ${sibling} --permission-mode dangerous --resume native-session -- 'continue here'`,
	);
	expect(
		buildTerminalAgentLaunch(db, { ...input, mode: "smart" }, [provider])
			.fullCommand,
	).toBe(
		`devin --model ${sibling} --permission-mode smart --resume native-session -- 'continue here'`,
	);
	expect(() =>
		buildTerminalAgentLaunch(db, { ...input, mode: "plan" }, [provider]),
	).toThrow('Unsupported launch mode "plan"');
});
