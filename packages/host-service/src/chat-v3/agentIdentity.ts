import { createHash } from "node:crypto";
import { presetForAnyHarness } from "@superset/chat/core";
import type { HostDb } from "../db";
import {
	chatLaunchPresetId,
	resolveHostAgentConfig,
} from "../terminal-agents/agent-config";
import { resolveDefaultAccountEnv } from "../trpc/router/usage/default-account";
import { providerForHarness } from "./providers";

/** A profile change invalidates a restore. A matching directory cannot identify a login. */
export function identityRevisionOf(input: {
	presetId: string;
	command: string;
	env: Record<string, string | undefined>;
}): string {
	const profile = [
		input.env.CLAUDE_CONFIG_DIR ?? null,
		input.env.CODEX_HOME ?? null,
	];
	return createHash("sha256")
		.update(JSON.stringify([input.presetId, input.command, profile]))
		.digest("hex")
		.slice(0, 32);
}

/** The current identity revision for a config id; null when it is gone. */
export function currentIdentityRevision(
	db: HostDb,
	harness: string,
	agentConfigId: string | null,
): string | null {
	const builtin = presetForAnyHarness(harness);
	const provider = builtin ? undefined : providerForHarness(db, harness);
	const presetId = builtin ?? provider?.id;
	if (!presetId) return null;
	const config = agentConfigId
		? resolveHostAgentConfig(db, agentConfigId)
		: null;
	if (agentConfigId && config?.id !== agentConfigId) return null;
	if (provider) {
		if (config && config.presetId !== provider.id) return null;
		const env = config?.env ?? {};
		return createHash("sha256")
			.update(
				JSON.stringify([
					provider.id,
					provider.publisher,
					provider.harness,
					provider.digest,
					config?.command ?? provider.binary,
					Object.keys(env)
						.sort()
						.map((key) => [key, env[key]]),
				]),
			)
			.digest("hex")
			.slice(0, 32);
	}
	const defaults = resolveDefaultAccountEnv(db, presetId);
	if (!agentConfigId)
		return identityRevisionOf({
			presetId,
			command: harness,
			env: defaults,
		});
	if (!config || chatLaunchPresetId(config) !== presetId) return null;
	return identityRevisionOf({
		presetId: config.presetId,
		command: config.command,
		env: {
			CLAUDE_CONFIG_DIR:
				config.env.CLAUDE_CONFIG_DIR ?? defaults.CLAUDE_CONFIG_DIR,
			CODEX_HOME: config.env.CODEX_HOME ?? defaults.CODEX_HOME,
		},
	});
}

export function canRecoverAccount(input: {
	recorded?: string;
	current: string | null;
	confirmedByUser?: boolean;
}): boolean {
	if (!input.current || (input.recorded && input.recorded !== input.current))
		return false;
	return input.confirmedByUser === true;
}
