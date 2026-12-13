import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { moveLegacyAppHome } from "@superset/agent-setup/legacy-home-move";
import { resolveUserHomeDir } from "@superset/agent-setup/paths";
import { publicEnvPair, readPublicEnv } from "@superset/shared/public-env";
import { getWorkspaceName } from "shared/env.shared";
import { IS_PROVIDER_TEST } from "shared/provider-test";

/**
 * The app home a Provider-Test process must use when it was launched
 * without the launcher's env (a browser protocol callback, a direct EXE
 * launch). The packaged entry normally sets this first; resolving it
 * here too means no entry path can fall through to the real profile.
 */
export function providerTestHomeDir(
	env: NodeJS.ProcessEnv,
	isProviderTest: boolean,
): string | undefined {
	if (!isProviderTest) return undefined;
	if (readPublicEnv("HOME_DIR", env)?.trim()) return undefined;
	const localAppData = env.LOCALAPPDATA;
	if (!localAppData || !isAbsolute(localAppData)) return undefined;
	return join(localAppData, "ParadevProviderTest", "home");
}

const providerTestHome = providerTestHomeDir(process.env, IS_PROVIDER_TEST);
if (providerTestHome) {
	Object.assign(process.env, publicEnvPair("HOME_DIR", providerTestHome));
}

const workspace = getWorkspaceName();
if (workspace && !readPublicEnv("HOME_DIR")?.trim()) {
	Object.assign(
		process.env,
		publicEnvPair(
			"HOME_DIR",
			join(resolveUserHomeDir(), `.paradev-${workspace}`),
		),
	);
}
const appHome = moveLegacyAppHome();
if (appHome.move === "moved") {
	console.log("[app-environment] Moved the app home to", appHome.homeDir);
} else if (appHome.move === "failed") {
	console.warn(
		"[app-environment] Could not move the app home; using",
		appHome.homeDir,
	);
}

Object.assign(process.env, publicEnvPair("HOME_DIR", appHome.homeDir));

export const SUPERSET_HOME_DIR = appHome.homeDir;

export const SUPERSET_HOME_DIR_MODE = 0o700;
export const SUPERSET_SENSITIVE_FILE_MODE = 0o600;

export function ensureSupersetHomeDirExists(): void {
	if (!existsSync(SUPERSET_HOME_DIR)) {
		mkdirSync(SUPERSET_HOME_DIR, {
			recursive: true,
			mode: SUPERSET_HOME_DIR_MODE,
		});
	}

	// Best-effort repair if the directory already existed with weak permissions.
	try {
		chmodSync(SUPERSET_HOME_DIR, SUPERSET_HOME_DIR_MODE);
	} catch (error) {
		console.warn(
			"[app-environment] Failed to chmod Paradev home dir (best-effort):",
			SUPERSET_HOME_DIR,
			error,
		);
	}
}

// For lowdb - use our own path instead of app.getPath("userData")
export const APP_STATE_PATH = join(SUPERSET_HOME_DIR, "app-state.json");

// Window geometry state (separate from UI state - main process only, sync I/O)
export const WINDOW_STATE_PATH = join(SUPERSET_HOME_DIR, "window-state.json");
