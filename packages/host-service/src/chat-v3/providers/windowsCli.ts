import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

export type ResolvedProviderCli =
	| {
			kind: "direct";
			command: string;
			argsPrefix: string[];
			sourcePath: string;
	  }
	| {
			kind: "npm-shim";
			command: string;
			argsPrefix: string[];
			sourcePath: string;
	  }
	| { kind: "unsupported-batch"; sourcePath: string }
	| { kind: "missing" };

const SHIM_TARGET = /%(?:~dp0|dp0)%[\\/]([^\s"']+\.(?:js|mjs|cjs))/gi;

const SHIM_LINE =
	/^(?:@)?(?:echo\b.*|goto\b.*|set\b.*|setlocal\b.*|call\s+:find_dp0\b.*|exit\b.*|if\b.*|else\b.*|:[a-z0-9_]+|\(|\)\s*(?:else\s*\(?)?|rem\b.*|"[^"]*"(?:\s+"[^"]*")?\s+%\*|node(?:\.exe)?\s+"[^"]*"\s+%\*|endlocal\s+&\s+goto\s+#_undefined_#\s+2>nul\s+\|\|\s+title\s+%comspec%\s+&\s+"[^"]*"(?:\s+"[^"]*")?\s+%\*)$/i;

export function parseNpmCmdShim(content: string): { target: string } | null {
	if (content.length > 64 * 1024) return null;
	const targets = new Set<string>();
	for (const match of content.matchAll(SHIM_TARGET)) {
		if (match[1]) targets.add(match[1].replace(/\//g, "\\"));
	}
	if (targets.size !== 1) return null;
	const [target] = [...targets];
	if (!target || !/(^|\\)node_modules\\/i.test(target)) return null;
	if (target.includes("..\\") || target.startsWith("\\")) return null;
	const lines = content
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	let forwardsArgs = false;
	for (const line of lines) {
		if (!SHIM_LINE.test(line)) return null;
		if (/%\*\s*$/.test(line) && /node/i.test(line)) forwardsArgs = true;
	}
	return forwardsArgs ? { target } : null;
}

function isFile(candidate: string): boolean {
	try {
		return statSync(candidate).isFile();
	} catch {
		return false;
	}
}

function isExecutable(candidate: string, windows: boolean): boolean {
	if (!isFile(candidate)) return false;
	if (windows) return true;
	try {
		accessSync(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export type ResolveProviderCliOptions = {
	platform?: NodeJS.Platform;
	runtime?: () => string | undefined;
};

function resolveShim(
	shimPath: string,
	pathEnv: string | undefined,
	options: ResolveProviderCliOptions,
): ResolvedProviderCli | null {
	let content: string;
	try {
		content = readFileSync(shimPath, "utf8");
	} catch {
		return null;
	}
	const parsed = parseNpmCmdShim(content);
	if (!parsed) return null;
	const dir = dirname(shimPath);
	const target = join(dir, ...parsed.target.split("\\"));
	if (!isFile(target)) return null;
	const siblingNode = join(dir, "node.exe");
	let command: string | undefined;
	if (isFile(siblingNode)) command = siblingNode;
	if (!command && options.runtime) command = options.runtime();
	if (!command) {
		const node = resolveProviderCli("node", pathEnv, {
			...options,
			runtime: undefined,
		});
		if (node.kind === "direct") command = node.command;
	}
	if (!command) return null;
	return {
		kind: "npm-shim",
		command,
		argsPrefix: [target],
		sourcePath: shimPath,
	};
}

export function resolveProviderCli(
	binary: string,
	pathEnv: string | undefined,
	options: ResolveProviderCliOptions = {},
): ResolvedProviderCli {
	const windows = (options.platform ?? process.platform) === "win32";
	if (!windows) {
		const dirs = /[\\/]/.test(binary) ? [""] : (pathEnv ?? "").split(delimiter);
		for (const dir of dirs) {
			const candidate = dir ? join(dir, binary) : binary;
			if (isExecutable(candidate, false))
				return {
					kind: "direct",
					command: candidate,
					argsPrefix: [],
					sourcePath: candidate,
				};
		}
		return { kind: "missing" };
	}
	const explicit = binary.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
	const batchExts = new Set(["cmd", "bat"]);
	const candidatesFor = (dir: string) => {
		const at = (name: string) => (dir ? join(dir, name) : name);
		if (explicit) return [at(binary)];
		return [
			at(`${binary}.exe`),
			at(`${binary}.com`),
			at(`${binary}.cmd`),
			at(`${binary}.bat`),
		];
	};
	const dirs = /[\\/]/.test(binary) ? [""] : (pathEnv ?? "").split(";");
	let unsupported: string | undefined;
	for (const dir of dirs) {
		for (const candidate of candidatesFor(dir)) {
			if (!isFile(candidate)) continue;
			const ext = candidate.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? "";
			if (ext === "exe" || ext === "com" || (!explicit && ext === ""))
				return {
					kind: "direct",
					command: candidate,
					argsPrefix: [],
					sourcePath: candidate,
				};
			if (batchExts.has(ext)) {
				const shim = resolveShim(candidate, pathEnv, options);
				if (shim) return shim;
				unsupported ??= candidate;
				continue;
			}
			return { kind: "missing" };
		}
	}
	return unsupported
		? { kind: "unsupported-batch", sourcePath: unsupported }
		: { kind: "missing" };
}

export type CliPresenceResult = true | "missing" | "unsupported";

export function providerCliPresence(
	binary: string,
	engineKind: "worker" | "acp",
	pathEnv: string | undefined,
): CliPresenceResult {
	const resolved = resolveProviderCli(binary, pathEnv);
	if (resolved.kind === "direct") return true;
	if (resolved.kind === "npm-shim")
		return engineKind === "acp" ? true : "unsupported";
	if (resolved.kind === "unsupported-batch") return "unsupported";
	return "missing";
}

export function cliRevisionOf(resolved: ResolvedProviderCli): string {
	if (resolved.kind === "missing") return "missing";
	try {
		const stat = statSync(resolved.sourcePath);
		const target =
			resolved.kind === "npm-shim" ? resolved.argsPrefix[0] : undefined;
		let suffix = "";
		if (target) {
			const targetStat = statSync(target);
			suffix = `|${target}:${targetStat.mtimeMs}:${targetStat.size}`;
		}
		return `${resolved.kind}:${resolved.sourcePath}:${stat.mtimeMs}:${stat.size}${suffix}`;
	} catch {
		return "missing";
	}
}
