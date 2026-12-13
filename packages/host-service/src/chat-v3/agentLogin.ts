import { cliChatProviders } from "@superset/chat/core";
import { envOverlayPrefix } from "@superset/shared/agent-prompt-launch";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";

const LOGINS: Record<string, { command: string; profileEnv?: string }> = {
	...Object.fromEntries(
		cliChatProviders.map((provider) => [
			provider.agent,
			{ command: provider.signInCommand },
		]),
	),
	claude: { command: "claude auth login", profileEnv: "CLAUDE_CONFIG_DIR" },
	codex: { command: "codex login", profileEnv: "CODEX_HOME" },
	opencode: { command: "opencode auth login" },
	agy: { command: "agy acp --login" },
};

function withProfile(
	command: string,
	profileEnv: string | undefined,
	env: NodeJS.ProcessEnv,
): string {
	const profile = profileEnv ? env[profileEnv] : undefined;
	const prefix =
		profileEnv && profile
			? envOverlayPrefix({ [profileEnv]: profile })
			: "";
	return `${prefix}${command}`;
}

export function agentLoginCommandForProvider(
	provider: Pick<ProviderDescriptor, "binary" | "signInCommand">,
	env: NodeJS.ProcessEnv,
): string | undefined {
	if (provider.signInCommand) {
		const known = LOGINS[provider.binary];
		return withProfile(
			provider.signInCommand,
			known?.profileEnv,
			env,
		);
	}
	return agentLoginCommand(provider.binary, env);
}

/**
 * Signs in the same login the chat's agent runs with: Claude Code keys its
 * Keychain item on the literal `CLAUDE_CONFIG_DIR`, so the launch's own value
 * goes with the command.
 */
export function agentLoginCommand(
	binary: string,
	env: NodeJS.ProcessEnv,
	providers?: readonly ProviderDescriptor[],
): string | undefined {
	const provider = providers?.find(
		(candidate) =>
			candidate.binary === binary || candidate.id === binary,
	);
	if (provider?.signInCommand) {
		return agentLoginCommandForProvider(provider, env);
	}
	const login = LOGINS[binary];
	if (!login) return undefined;
	return withProfile(login.command, login.profileEnv, env);
}
