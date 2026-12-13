if (process.env.SUPERSET_POSTINSTALL_RUNNING) process.exit(0);

process.env.SUPERSET_POSTINSTALL_RUNNING = "1";

function run(...args: string[]): number {
	return Bun.spawnSync([process.execPath, "run", ...args], {
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	}).exitCode;
}

run("sherif");

// Direct workspace commands bypass Turbo's catalog build.
if (run("--filter=@superset/i18n", "build") !== 0) {
	console.error(
		"postinstall: lingui compile failed; run 'bun run check:i18n' for details",
	);
}

if (process.env.CI) process.exit(0);

const desktop = "--filter=@superset/desktop";
const electronStatus = run(desktop, "install:electron");
if (electronStatus !== 0) process.exit(electronStatus);

// Electron's V8 headers require a newer compiler than Debian Bookworm's GCC.
if (
	process.platform === "linux" &&
	!process.env.CC &&
	Bun.which("clang++-16")
) {
	process.env.CC = "clang-16";
	process.env.CXX = "clang++-16";
}

process.exit(run(desktop, "install:deps"));
