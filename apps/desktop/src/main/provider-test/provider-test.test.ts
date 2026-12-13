import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveHostId } from "@superset/shared/host-info";
import { startProviderTest } from "./provider-test";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "provider test "));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function launch(env: NodeJS.ProcessEnv, primary = true) {
	const paths: Record<string, string> = {};
	const events: string[] = [];
	startProviderTest(
		{
			setPath(key, value) {
				paths[key] = value;
			},
			setAppLogsPath(value) {
				paths.logs = value ?? "";
			},
			requestSingleInstanceLock() {
				events.push(`lock ${paths.userData}`);
				return primary;
			},
			exit(code) {
				events.push(`exit ${code}`);
			},
		},
		env,
		() => {
			events.push(`main ${env.SUPERSET_HOME_DIR}`);
		},
	);
	return { paths, events, hostId: resolveHostId(env, () => "normal-host") };
}

test("the launcher and a bare protocol invocation take the same lock before main loads", () => {
	const local = join(root, "Local");
	const profile = join(local, "ParadevProviderTest");
	const userData = join(profile, "electron");
	const home = join(profile, "home");
	const user = join(root, "unchanged-user");
	const environment = { LOCALAPPDATA: local, USERPROFILE: user, HOME: user };
	const launcher = {
		...environment,
		SUPERSET_HOME_DIR: home,
		PARADEV_HOME_DIR: home,
	};
	expect(launch(launcher).events).toEqual([`lock ${userData}`, `main ${home}`]);
	const callback = launch(environment, false);
	expect(callback.events).toEqual([`lock ${userData}`, "exit 0"]);
	expect(callback.paths).toEqual({
		userData,
		sessionData: userData,
		logs: join(userData, "logs"),
	});
	expect(environment.USERPROFILE).toBe(user);
	expect(environment.HOME).toBe(user);
	expect(existsSync(user)).toBe(false);
});

test("a cold launch replaces inherited production paths and reuses only this profile's host ID", () => {
	const env = {
		LOCALAPPDATA: root,
		SUPERSET_HOME_DIR: join(root, "production"),
		PARADEV_HOME_DIR: join(root, "other"),
		HOST_CLIENT_ID: "normal-host",
	};
	const { hostId } = launch(env);
	expect(env.SUPERSET_HOME_DIR).toBe(join(root, "ParadevProviderTest", "home"));
	expect(env.PARADEV_HOME_DIR).toBe(env.SUPERSET_HOME_DIR);
	expect(hostId).toMatch(/^[a-f0-9]{32}$/);
	expect(launch({ LOCALAPPDATA: root }).hostId).toBe(hostId);
	expect(launch({ LOCALAPPDATA: join(root, "other-root") }).hostId).not.toBe(
		hostId,
	);
});

test("missing or relative LOCALAPPDATA cannot fall back to the user's regular profile", () => {
	expect(() => launch({})).toThrow("LOCALAPPDATA");
	expect(() => launch({ LOCALAPPDATA: "relative" })).toThrow("LOCALAPPDATA");
});
