import fs from "node:fs";
import nodePath from "node:path";
import type { ExternalApp } from "@superset/local-db";

const winPath = nodePath.win32;

export interface AppCommand {
	command: string;
	args: string[];
	/** Resolve once the process starts instead of waiting for it to exit. */
	detached?: boolean;
	cwd?: string;
	windowsHide?: boolean;
	windowsVerbatimArguments?: boolean;
}

export interface WindowsLookup {
	env: NodeJS.ProcessEnv;
	fileExists: (path: string) => boolean;
	isDirectory: (path: string) => boolean;
	listDir: (path: string) => string[];
}

type Root = "LOCALAPPDATA" | "ProgramFiles";

interface WindowsAppSpec {
	installPaths?: [Root, string][];
	versionedInstall?: { prefix: string; exe: string };
	toolboxScripts?: string[];
	cliNames?: string[];
}

const programs = (relative: string): [Root, string] => [
	"LOCALAPPDATA",
	winPath.join("Programs", relative),
];
const programFiles = (relative: string): [Root, string] => [
	"ProgramFiles",
	relative,
];

const jetbrains = (
	prefix: string,
	exe: string,
	toolboxScripts: string[],
): WindowsAppSpec => ({
	versionedInstall: { prefix, exe },
	toolboxScripts,
	cliNames: toolboxScripts,
});

const WINDOWS_APPS: Partial<Record<ExternalApp, WindowsAppSpec>> = {
	vscode: {
		installPaths: [
			programs("Microsoft VS Code\\Code.exe"),
			programFiles("Microsoft VS Code\\Code.exe"),
		],
		cliNames: ["code"],
	},
	"vscode-insiders": {
		installPaths: [
			programs("Microsoft VS Code Insiders\\Code - Insiders.exe"),
			programFiles("Microsoft VS Code Insiders\\Code - Insiders.exe"),
		],
		cliNames: ["code-insiders"],
	},
	cursor: {
		installPaths: [
			programs("cursor\\Cursor.exe"),
			programFiles("cursor\\Cursor.exe"),
		],
		cliNames: ["cursor"],
	},
	antigravity: {
		installPaths: [
			programs("antigravity\\Antigravity.exe"),
			programFiles("Antigravity\\Antigravity.exe"),
		],
		cliNames: ["antigravity"],
	},
	devin: {
		installPaths: [programs("Devin\\Devin.exe")],
		cliNames: ["devin-desktop", "devin"],
	},
	zed: {
		installPaths: [programs("Zed\\Zed.exe"), programFiles("Zed\\Zed.exe")],
		cliNames: ["zed"],
	},
	warp: {
		installPaths: [programs("Warp\\warp.exe")],
		cliNames: ["warp"],
	},
	sublime: {
		installPaths: [
			programFiles("Sublime Text\\subl.exe"),
			programFiles("Sublime Text 3\\subl.exe"),
		],
		cliNames: ["subl"],
	},
	fleet: {
		installPaths: [programs("Fleet\\Fleet.exe")],
		toolboxScripts: ["fleet"],
		cliNames: ["fleet"],
	},
	intellij: jetbrains("IntelliJ IDEA", "idea64.exe", ["idea"]),
	webstorm: jetbrains("WebStorm", "webstorm64.exe", ["webstorm"]),
	pycharm: jetbrains("PyCharm", "pycharm64.exe", ["pycharm"]),
	phpstorm: jetbrains("PhpStorm", "phpstorm64.exe", ["phpstorm"]),
	rubymine: jetbrains("RubyMine", "rubymine64.exe", ["rubymine"]),
	goland: jetbrains("GoLand", "goland64.exe", ["goland"]),
	clion: jetbrains("CLion", "clion64.exe", ["clion"]),
	rider: jetbrains("JetBrains Rider", "rider64.exe", ["rider"]),
	datagrip: jetbrains("DataGrip", "datagrip64.exe", ["datagrip"]),
	rustrover: jetbrains("RustRover", "rustrover64.exe", ["rustrover"]),
	"android-studio": {
		installPaths: [
			programFiles("Android\\Android Studio\\bin\\studio64.exe"),
			programs("Android Studio\\bin\\studio64.exe"),
		],
		toolboxScripts: ["studio"],
		cliNames: ["studio64", "studio"],
	},
};

const CMD_META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

function escapeCmdCommand(command: string): string {
	return command.replace(CMD_META_CHARS, "^$1");
}

function escapeCmdArgument(arg: string): string {
	const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
	return quoted.replace(CMD_META_CHARS, "^$1");
}

/** Runs a `.cmd`/`.bat` file through cmd.exe with every argument quoted and caret-escaped. */
export function cmdScriptCommand(
	script: string,
	args: string[],
	env: NodeJS.ProcessEnv,
): AppCommand {
	const line = [escapeCmdCommand(script), ...args.map(escapeCmdArgument)].join(
		" ",
	);
	return {
		command: getEnv(env, "ComSpec") ?? "cmd.exe",
		args: ["/d", "/s", "/c", `"${line}"`],
		detached: true,
		windowsHide: true,
		windowsVerbatimArguments: true,
	};
}

function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const key = Object.keys(env).find(
		(k) => k.toLowerCase() === name.toLowerCase(),
	);
	return key ? env[key] : undefined;
}

function rootDir(env: NodeJS.ProcessEnv, root: Root): string | undefined {
	if (root === "ProgramFiles") {
		return getEnv(env, "ProgramFiles") ?? "C:\\Program Files";
	}
	return getEnv(env, "LOCALAPPDATA");
}

const DIRECT_EXTENSIONS = new Set([".exe", ".com"]);
const SCRIPT_EXTENSIONS = new Set([".cmd", ".bat"]);

/** Finds `name` on PATH, following PATHEXT order like cmd.exe does. */
export function findWindowsExecutable(
	name: string,
	lookup: WindowsLookup,
): string | null {
	const extensions = (getEnv(lookup.env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
		.split(";")
		.map((ext) => ext.toLowerCase())
		.filter((ext) => DIRECT_EXTENSIONS.has(ext) || SCRIPT_EXTENSIONS.has(ext));
	for (const dir of (getEnv(lookup.env, "PATH") ?? "").split(";")) {
		if (!dir) continue;
		for (const ext of extensions) {
			const candidate = winPath.join(dir, name + ext);
			if (lookup.fileExists(candidate)) return candidate;
		}
	}
	return null;
}

function launch(
	executable: string,
	args: string[],
	env: NodeJS.ProcessEnv,
): AppCommand {
	if (SCRIPT_EXTENSIONS.has(winPath.extname(executable).toLowerCase())) {
		return cmdScriptCommand(executable, args, env);
	}
	return { command: executable, args, detached: true, windowsHide: true };
}

function versionedInstalls(
	spec: NonNullable<WindowsAppSpec["versionedInstall"]>,
	lookup: WindowsLookup,
): string[] {
	const parents = [
		winPath.join(rootDir(lookup.env, "ProgramFiles") ?? "", "JetBrains"),
		winPath.join(rootDir(lookup.env, "LOCALAPPDATA") ?? "", "Programs"),
	];
	return parents.flatMap((parent) =>
		lookup
			.listDir(parent)
			.filter((name) => name.startsWith(spec.prefix))
			.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
			.map((name) => winPath.join(parent, name, "bin", spec.exe)),
	);
}

function terminalCommands(
	targetPath: string,
	lookup: WindowsLookup,
): AppCommand[] {
	const dir = lookup.isDirectory(targetPath)
		? targetPath
		: winPath.dirname(targetPath);
	return [
		{ command: "wt.exe", args: ["-d", dir], detached: true },
		{
			command: "powershell.exe",
			args: ["-NoExit"],
			cwd: dir,
			detached: true,
		},
	];
}

/** Returns only candidates that exist, so an empty list means "not installed". */
export function getWindowsAppCommand(
	app: ExternalApp,
	targetPath: string,
	lookup: WindowsLookup,
): AppCommand[] | null {
	if (app === "terminal") return terminalCommands(targetPath, lookup);

	const spec = WINDOWS_APPS[app];
	if (!spec) return null;

	const executables: string[] = [];
	for (const [root, relative] of spec.installPaths ?? []) {
		const base = rootDir(lookup.env, root);
		if (base) executables.push(winPath.join(base, relative));
	}
	if (spec.versionedInstall) {
		executables.push(...versionedInstalls(spec.versionedInstall, lookup));
	}
	const localAppData = rootDir(lookup.env, "LOCALAPPDATA");
	for (const script of spec.toolboxScripts ?? []) {
		if (!localAppData) break;
		executables.push(
			winPath.join(
				localAppData,
				"JetBrains",
				"Toolbox",
				"scripts",
				`${script}.cmd`,
			),
		);
	}

	const found = executables.filter((exe) => lookup.fileExists(exe));
	for (const name of spec.cliNames ?? []) {
		const resolved = findWindowsExecutable(name, lookup);
		if (resolved) found.push(resolved);
	}

	return [...new Set(found)].map((exe) =>
		launch(exe, [targetPath], lookup.env),
	);
}

function safeIsFile(path: string): boolean {
	try {
		return fs.statSync(path).isFile();
	} catch {
		return false;
	}
}

function safeIsDirectory(path: string): boolean {
	try {
		return fs.statSync(path).isDirectory();
	} catch {
		return false;
	}
}

function safeListDir(path: string): string[] {
	try {
		return fs.readdirSync(path);
	} catch {
		return [];
	}
}

export const defaultWindowsLookup = (): WindowsLookup => ({
	env: process.env,
	fileExists: safeIsFile,
	isDirectory: safeIsDirectory,
	listDir: safeListDir,
});
