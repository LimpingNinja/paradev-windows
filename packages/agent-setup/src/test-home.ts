import path from "node:path";

/**
 * Home variables a test must override before touching user-level config.
 * `os.homedir()` reads USERPROFILE on Windows (then HOMEDRIVE + HOMEPATH), not
 * HOME, so overriding HOME alone leaves Windows tests writing the real profile.
 * APPDATA and LOCALAPPDATA are the Windows config roots agents write under.
 */
const USER_HOME_ENV_KEYS = [
	"HOME",
	"USERPROFILE",
	"HOMEDRIVE",
	"HOMEPATH",
	"APPDATA",
	"LOCALAPPDATA",
] as const;

/**
 * Points every user-home and Windows config lookup at `home` and returns a
 * restore function. Restore before deleting the directory.
 */
export function setTestUserHome(home: string): () => void {
	const saved = USER_HOME_ENV_KEYS.map(
		(key) => [key, process.env[key]] as const,
	);
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	const { root } = path.parse(home);
	process.env.HOMEDRIVE = root.replace(/[\\/]+$/, "");
	process.env.HOMEPATH = home.slice(root.length - 1);
	process.env.APPDATA = path.join(home, "AppData", "Roaming");
	process.env.LOCALAPPDATA = path.join(home, "AppData", "Local");
	return () => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
}
