import { prerelease } from "semver";

export const STABLE_APP_ID = "com.superset.desktop";
export const CANARY_APP_ID = "com.superset.desktop.canary";

/** The appId electron-builder gives the build, which the NSIS shortcut also carries. */
export function getBuilderAppId(version: string): string {
	return prerelease(version)?.length ? CANARY_APP_ID : STABLE_APP_ID;
}
