export const PROVIDER_TEST_APP_ID = "com.superset.desktop.providertest";
export const PROVIDER_TEST_PROTOCOL = "superset-provider-test";

export function isProviderTestBuild(
	platform: NodeJS.Platform,
	displayName: string | undefined,
): boolean {
	return platform === "win32" && displayName === "Paradev Provider-Test";
}

export const IS_PROVIDER_TEST =
	process.env.NODE_ENV === "production" &&
	isProviderTestBuild(process.platform, process.env.DESKTOP_DISPLAY_NAME);

export function shouldSkipProtocolRegistration(
	providerTest: boolean,
	argv: readonly string[],
): boolean {
	return providerTest && argv.includes("--provider-test-skip-registration");
}
