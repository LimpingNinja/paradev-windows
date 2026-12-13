import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopProtocols } from "shared/constants";
import { startProviderTest } from "../provider-test/provider-test";
import { providerTestHomeDir } from "./app-environment";
import { findDeepLinkInArgv } from "./deep-link";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "provider-test-reentry-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("providerTestHomeDir", () => {
	test("selects the isolated home only for Provider-Test without an explicit home", () => {
		const local = join(root, "Local");
		expect(providerTestHomeDir({ LOCALAPPDATA: local }, true)).toBe(
			join(local, "ParadevProviderTest", "home"),
		);
		expect(providerTestHomeDir({ LOCALAPPDATA: local }, false)).toBeUndefined();
		expect(
			providerTestHomeDir(
				{ LOCALAPPDATA: local, PARADEV_HOME_DIR: join(root, "launcher") },
				true,
			),
		).toBeUndefined();
		expect(providerTestHomeDir({}, true)).toBeUndefined();
		expect(
			providerTestHomeDir({ LOCALAPPDATA: "relative" }, true),
		).toBeUndefined();
	});
});

describe("protocol re-entry without launcher env", () => {
	test("takes the test profile and lock before main, and keeps the synthetic callback", () => {
		const local = join(root, "Local");
		const profile = join(local, "ParadevProviderTest");
		const userData = join(profile, "electron");
		const home = join(profile, "home");
		const env: NodeJS.ProcessEnv = { LOCALAPPDATA: local };
		const argv = [
			"Paradev Provider-Test.exe",
			"superset-provider-test://auth/callback?state=synthetic&token=fixture&expiresAt=2099-01-01",
		];

		expect(providerTestHomeDir({ ...env }, true)).toBe(home);

		const events: string[] = [];
		const paths: Record<string, string> = {};
		startProviderTest(
			{
				setPath(key, value) {
					paths[key] = value;
					events.push(`setPath ${key}`);
				},
				setAppLogsPath(value) {
					paths.logs = value ?? "";
				},
				requestSingleInstanceLock() {
					events.push("lock");
					return true;
				},
				exit(code) {
					events.push(`exit ${code}`);
				},
			},
			env,
			() => {
				events.push("main");
			},
		);

		expect(events).toEqual([
			"setPath userData",
			"setPath sessionData",
			"lock",
			"main",
		]);
		expect(paths.userData).toBe(userData);
		expect(env.SUPERSET_HOME_DIR).toBe(home);
		expect(env.PARADEV_HOME_DIR).toBe(home);
		expect(
			findDeepLinkInArgv(argv, desktopProtocols(undefined, true).accept),
		).toBe(argv[1]);
		expect(
			findDeepLinkInArgv(
				["Paradev Provider-Test.exe", "paradev://auth/callback?state=x"],
				desktopProtocols(undefined, true).accept,
			),
		).toBeUndefined();
	});
});
