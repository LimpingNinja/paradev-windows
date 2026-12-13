import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { App } from "electron";

function profileHostId(home: string): string {
	const file = join(home, "host-client-id");
	try {
		writeFileSync(file, randomBytes(16).toString("hex"), { flag: "wx" });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const id = readFileSync(file, "utf8").trim();
	if (!/^[a-f0-9]{32}$/.test(id))
		throw new Error("Invalid Provider-Test host ID");
	return id;
}

export function startProviderTest(
	app: Pick<
		App,
		"setPath" | "setAppLogsPath" | "requestSingleInstanceLock" | "exit"
	>,
	env: NodeJS.ProcessEnv,
	startMain: () => void,
): void {
	if (!env.LOCALAPPDATA || !isAbsolute(env.LOCALAPPDATA)) {
		throw new Error(
			"Provider-Test requires an absolute LOCALAPPDATA directory",
		);
	}
	const root = join(env.LOCALAPPDATA, "ParadevProviderTest");
	const home = join(root, "home");
	const userData = join(root, "electron");
	env.SUPERSET_HOME_DIR = home;
	env.PARADEV_HOME_DIR = home;
	mkdirSync(userData, { recursive: true });
	app.setPath("userData", userData);
	app.setPath("sessionData", userData);
	app.setAppLogsPath(join(userData, "logs"));
	if (!app.requestSingleInstanceLock()) {
		app.exit(0);
		return;
	}
	mkdirSync(home, { recursive: true });
	env.HOST_CLIENT_ID = profileHostId(home);
	startMain();
}
