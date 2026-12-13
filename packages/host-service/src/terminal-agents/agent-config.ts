import {
	chatHarnessForPreset,
	cliChatProviders,
	presetForAnyHarness,
} from "@superset/chat/core";
import { resolveAgentLaunchPresetId } from "@superset/shared/agent-models";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { asc, eq } from "drizzle-orm";
import type { HostDb } from "../db";
import { hostAgentConfigs } from "../db/schema";
import { resolveDefaultAccountEnv } from "../trpc/router/usage/default-account";

export interface ResolvedHostAgentConfig {
	id: string;
	presetId: string;
	label: string;
	command: string;
	args: string[];
	promptTransport: "argv" | "stdin";
	promptArgs: string[];
	resumeArgs: string[];
	forkArgs: string[];
	env: Record<string, string>;
}

function parseArgv(value: string): string[] {
	try {
		const parsed = JSON.parse(value);
		if (
			!Array.isArray(parsed) ||
			parsed.some((entry) => typeof entry !== "string")
		) {
			return [];
		}
		return parsed as string[];
	} catch {
		return [];
	}
}

function parseEnv(value: string): Record<string, string> {
	try {
		const parsed = JSON.parse(value);
		if (
			parsed === null ||
			typeof parsed !== "object" ||
			Array.isArray(parsed) ||
			Object.values(parsed).some((entry) => typeof entry !== "string")
		) {
			return {};
		}
		return parsed as Record<string, string>;
	} catch {
		return {};
	}
}

function rowToConfig(
	row: typeof hostAgentConfigs.$inferSelect,
): ResolvedHostAgentConfig {
	return {
		id: row.id,
		presetId: row.presetId,
		label: row.label,
		command: row.command,
		args: parseArgv(row.argsJson),
		promptTransport: row.promptTransport as "argv" | "stdin",
		promptArgs: parseArgv(row.promptArgsJson),
		resumeArgs: parseArgv(row.resumeArgsJson),
		forkArgs: parseArgv(row.forkArgsJson),
		env: parseEnv(row.envJson),
	};
}

/**
 * Look up a HostAgentConfig by its instance id first, then fall back to the
 * lowest-`order` row matching by presetId. Preset ids are short slugs;
 * instance ids are UUIDs — they don't collide.
 */
export function resolveHostAgentConfig(
	db: HostDb,
	agent: string,
): ResolvedHostAgentConfig | null {
	const byId = db
		.select()
		.from(hostAgentConfigs)
		.where(eq(hostAgentConfigs.id, agent))
		.get();
	if (byId) return rowToConfig(byId);

	const byPreset = db
		.select()
		.from(hostAgentConfigs)
		.where(eq(hostAgentConfigs.presetId, agent))
		.orderBy(asc(hostAgentConfigs.displayOrder))
		.get();
	if (byPreset) return rowToConfig(byPreset);

	return null;
}

/**
 * The account env an agent config launches under. The Usage tab's default
 * account supplies `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, and per-agent env
 * wins, so a "Claude (work)" agent with its own config dir stays pinned.
 * Anything that reads the agent's session store must look where this points.
 */
export function agentLaunchEnv(
	db: HostDb,
	config: Pick<ResolvedHostAgentConfig, "presetId" | "env">,
): Record<string, string> {
	return { ...resolveDefaultAccountEnv(db, config.presetId), ...config.env };
}

type ChatConfigIdentity = Pick<
	ResolvedHostAgentConfig,
	"presetId" | "command"
>;

export function readyProviderForPreset(
	providers: readonly ProviderDescriptor[] | undefined,
	presetId: string,
): ProviderDescriptor | undefined {
	return providers?.find(
		(provider) => provider.id === presetId && provider.state === "ready",
	);
}

export function providerForPresetIn(
	providers: readonly ProviderDescriptor[] | undefined,
	presetId: string,
): ProviderDescriptor | undefined {
	return providers?.find(
		(provider) => provider.id === presetId && provider.source !== "catalog",
	);
}

export function providerForHarnessIn(
	providers: readonly ProviderDescriptor[] | undefined,
	harness: string,
): ProviderDescriptor | undefined {
	return providers?.find(
		(provider) =>
			provider.harness === harness && provider.source !== "catalog",
	);
}

export function chatPresetIdForConfig(
	config: ChatConfigIdentity,
	providers?: readonly ProviderDescriptor[],
): string | undefined {
	const explicit = readyProviderForPreset(providers, config.presetId);
	if (explicit?.capabilities.includes("chat")) return explicit.id;
	const legacy = chatLaunchPresetId(config);
	return chatHarnessForPreset(legacy) ? legacy : undefined;
}

export function chatHarnessForConfig(
	config: ChatConfigIdentity,
	providers?: readonly ProviderDescriptor[],
): string | undefined {
	const explicit = readyProviderForPreset(providers, config.presetId);
	if (explicit?.capabilities.includes("chat")) return explicit.harness;
	return chatHarnessForPreset(chatLaunchPresetId(config));
}

export function storedChatHarnessForConfig(
	config: ChatConfigIdentity,
	providers?: readonly ProviderDescriptor[],
): string | undefined {
	const explicit = providerForPresetIn(providers, config.presetId);
	if (explicit?.capabilities.includes("chat")) return explicit.harness;
	return chatHarnessForPreset(chatLaunchPresetId(config));
}

export function presetIdForChatHarness(
	harness: string,
	providers?: readonly ProviderDescriptor[],
): string | undefined {
	return providerForHarnessIn(providers, harness)?.id ??
		presetForAnyHarness(harness);
}

export function configMatchesChatPreset(
	config: ChatConfigIdentity,
	presetId: string,
	providers?: readonly ProviderDescriptor[],
): boolean {
	if (config.presetId === presetId) return true;
	return chatPresetIdForConfig(config, providers) === presetId;
}

export function chatLaunchPresetId(
	config: Pick<ResolvedHostAgentConfig, "presetId" | "command">,
): string {
	const launchPresetId = resolveAgentLaunchPresetId(
		config.presetId,
		config.command,
	);
	if (!config.presetId.startsWith("custom")) return launchPresetId;
	const [commandToken = ""] = config.command.trim().split(/\s+/);
	const executable = (commandToken.split(/[\\/]/).pop() ?? "")
		.toLowerCase()
		.replace(/\.exe$/, "");
	return executable === "claude" ||
		executable === "codex" ||
		cliChatProviders.some((p) => p.agent === executable)
		? executable
		: launchPresetId;
}
