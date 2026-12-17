import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const profile = mkdtempSync(join(import.meta.dir, ".profile-"));
try {
	const child = spawn(
		process.execPath,
		["--no-env-file", join(import.meta.dir, "verify.ts")],
		{
			cwd: profile,
			windowsHide: true,
			stdio: "inherit",
			env: {
				CI: "1",
				ORGANIZATION_ID: crypto.randomUUID(),
				HOST_DB_PATH: ":memory:",
				HOST_MIGRATIONS_FOLDER: join(
					import.meta.dir,
					"../../../packages/host-service/drizzle",
				),
				AUTH_TOKEN: "fixture",
				SUPERSET_API_URL: "https://fixture.invalid",
				PATH: dirname(process.execPath),
				SystemRoot: process.env.SystemRoot,
				WINDIR: process.env.WINDIR,
				USERPROFILE: profile,
				HOME: profile,
				LOCALAPPDATA: profile,
				APPDATA: profile,
				TEMP: profile,
				TMP: profile,
				TMPDIR: profile,
				SUPERSET_HOST_RUN_MODE: "local",
				SUPERSET_HOME_DIR: profile,
				PARADEV_HOME_DIR: profile,
			},
		},
	);
	const [code] = await once(child, "close");
	process.exitCode = code ?? 1;
} finally {
	rmSync(profile, { recursive: true, force: true });
}
