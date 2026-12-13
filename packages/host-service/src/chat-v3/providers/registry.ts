import { createHash } from "node:crypto";
import {
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { InstalledProvider } from "@superset/agent-setup";
import { chatHarnessForPreset, chatStartModes } from "@superset/chat/core";
import type { HarnessFactory, HarnessRegistry } from "@superset/chat-runtime";
import { BUILTIN_TERMINAL_AGENTS } from "@superset/shared/agent-command";
import {
	type ProviderDescriptor,
	type ProviderSnapshot,
	providerManifestSchema,
} from "@superset/shared/chat-providers";
import { ACP_HARNESSES } from "../acpCatalogue";
import { providerCliPresence, resolveProviderCli } from "./windowsCli";

const builtinProviders: ProviderDescriptor[] = BUILTIN_TERMINAL_AGENTS.flatMap(
	(p) => {
		const harness = chatHarnessForPreset(p.id);
		if (!harness) return [];
		const modes = chatStartModes(p.id);
		const binary = ACP_HARNESSES[harness]?.binary ?? p.id;
		const d: ProviderDescriptor = {
			id: p.id,
			harness,
			label: p.label,
			binary,
			description: p.description ?? "",
			publisher: "paradev",
			version: "bundled",
			source: "builtin",
			state: "ready",
			digest: "bundled",
			access: [],
			capabilities: ["chat", "terminal", "models", "delegate"],
			startModes: modes ? { ...modes, modes: [...modes.modes] } : undefined,
		};
		return [d];
	},
);
const protectedIds = new Set(builtinProviders.map((p) => p.id));
const protectedHarnesses = new Set([
	...Object.keys(ACP_HARNESSES),
	"claude-code",
	"codex",
	...builtinProviders.map((p) => p.harness),
]);

function icon(p: InstalledProvider) {
	if (!p.manifest.icon) return undefined;
	try {
		const path = join(p.directory, p.manifest.icon);
		if (statSync(path).size <= 256 * 1024)
			return "data:image/png;base64," + readFileSync(path).toString("base64");
	} catch {}
	return undefined;
}

export function binaryOnPath(
	binary: string,
	pathEnv: string | undefined,
): boolean {
	const resolved = resolveProviderCli(binary, pathEnv);
	return resolved.kind === "direct" || resolved.kind === "npm-shim";
}

export type CliPresence = (
	p: InstalledProvider,
) => boolean | "missing" | "unsupported" | undefined;

export function needsVendorCli(p: InstalledProvider): boolean {
	return p.manifest.engine.kind === "acp" || Boolean(p.manifest.minVersion);
}

const defaultCliPresence: CliPresence = (p) =>
	providerCliPresence(
		p.manifest.binary,
		p.manifest.engine.kind,
		process.env.PATH,
	);

export function describe(
	p: InstalledProvider,
	source: "installed" | "catalog",
	cliProblem?: "missing" | "unsupported",
): ProviderDescriptor {
	const {
		id,
		harness,
		label,
		description,
		publisher,
		version,
		binary,
		minVersion,
		startModes,
		capabilities,
		access,
		models,
		efforts,
		terminal,
		loginArgs,
	} = p.manifest;
	const signInCommand =
		loginArgs?.length && loginArgs.every((arg) => /^[a-zA-Z0-9._-]+$/.test(arg))
			? [binary, ...loginArgs].join(" ")
			: undefined;
	return {
		id,
		harness,
		label,
		description,
		publisher,
		version,
		binary,
		minVersion,
		startModes,
		capabilities,
		access,
		models,
		efforts,
		terminal: terminal
			? {
					args: terminal.args,
					...(terminal.env ? { env: terminal.env } : {}),
					...(terminal.promptTransport
						? { promptTransport: terminal.promptTransport }
						: {}),
					...(terminal.promptArgs ? { promptArgs: terminal.promptArgs } : {}),
					...(terminal.resumeArgs ? { resumeArgs: terminal.resumeArgs } : {}),
					...(terminal.forkArgs ? { forkArgs: terminal.forkArgs } : {}),
					...(terminal.modelFlag ? { modelFlag: terminal.modelFlag } : {}),
					...(terminal.modelEnv ? { modelEnv: terminal.modelEnv } : {}),
					...(terminal.effortFlag !== undefined
						? { effortFlag: terminal.effortFlag }
						: {}),
					...(terminal.effortValuePrefix
						? { effortValuePrefix: terminal.effortValuePrefix }
						: {}),
					...(terminal.modeFlag ? { modeFlag: terminal.modeFlag } : {}),
					...(terminal.modes ? { modes: terminal.modes } : {}),
					...(terminal.modelVariants
						? { modelVariants: terminal.modelVariants }
						: {}),
					...(terminal.requiresModel ? { requiresModel: true } : {}),
				}
			: undefined,
		signInCommand,
		source,
		digest: p.digest,
		state:
			source === "catalog"
				? "available"
				: !p.enabled
					? "disabled"
					: cliProblem
						? "unavailable"
						: "ready",
		...(cliProblem && source === "installed" && p.enabled
			? {
					detail:
						cliProblem === "unsupported"
							? `Only a Windows batch file for ${binary} was found, and this provider cannot run it safely. Install a native ${binary} program (.exe) and refresh.`
							: `${binary} was not found on this machine, so this provider cannot start yet. Install ${binary}${minVersion ? ` ${minVersion} or newer` : ""} and refresh.`,
				}
			: {}),
		iconUrl: icon(p),
	};
}

export function validOwnership(p: InstalledProvider) {
	const { id, harness, publisher } = p.manifest;
	if (protectedIds.has(id) || protectedHarnesses.has(harness)) return false;
	if (
		BUILTIN_TERMINAL_AGENTS.some((a) => a.id === id) &&
		publisher !== "paradev"
	)
		return false;
	return (
		!["__proto__", "prototype", "constructor"].includes(id) &&
		!["__proto__", "prototype", "constructor"].includes(harness)
	);
}

const MAX_INACTIVE = 256;

function pickInactive(raw: unknown): ProviderDescriptor | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const d = raw as Record<string, unknown>;
	const str = (v: unknown, max = 1000) =>
		typeof v === "string" && v.length <= max ? v : undefined;
	const id = str(d.id, 80);
	const harness = str(d.harness, 80);
	const label = str(d.label, 160);
	const binary = str(d.binary, 120);
	if (!id || !harness || !label || !binary) return undefined;
	if (d.source !== "installed") return undefined;
	const arr = (v: unknown) =>
		Array.isArray(v)
			? v.filter((x): x is string => typeof x === "string").slice(0, 32)
			: [];
	return {
		id,
		harness,
		label,
		binary,
		description: str(d.description) ?? "",
		publisher: str(d.publisher, 80) ?? "",
		version: str(d.version, 32) ?? "",
		minVersion: str(d.minVersion, 40),
		capabilities: arr(d.capabilities) as ProviderDescriptor["capabilities"],
		access: arr(d.access) as ProviderDescriptor["access"],
		startModes:
			typeof d.startModes === "object" && d.startModes !== null
				? (d.startModes as ProviderDescriptor["startModes"])
				: undefined,
		models: Array.isArray(d.models)
			? (d.models.slice(0, 1000) as ProviderDescriptor["models"])
			: undefined,
		efforts: Array.isArray(d.efforts)
			? (d.efforts.slice(0, 50) as ProviderDescriptor["efforts"])
			: undefined,
		terminal: providerManifestSchema.shape.terminal.safeParse(d.terminal).data,
		signInCommand: str(d.signInCommand, 256),
		iconUrl:
			typeof d.iconUrl === "string" &&
			d.iconUrl.startsWith("data:image/png;base64,") &&
			d.iconUrl.length <= 384 * 1024
				? d.iconUrl
				: undefined,
		source: "installed",
		digest: str(d.digest, 128) ?? "",
		state: "unavailable",
	};
}

export type ProviderRegistryOptions = {
	inactiveFile?: string;
	cliPresence?: CliPresence;
};

export class ProviderRegistry {
	readonly harnesses: HarnessRegistry = new Map();
	private builtins: HarnessRegistry = new Map();
	private factory?: (entry: InstalledProvider) => HarnessFactory;
	private previous = new Map<string, ProviderDescriptor>();
	private readonly inactiveFile?: string;
	private readonly cliPresence: CliPresence;
	active = new Map<string, InstalledProvider>();
	snapshot: ProviderSnapshot = {
		revision: "",
		providers: builtinProviders,
		canManage: false,
	};

	constructor(options: ProviderRegistryOptions = {}) {
		this.inactiveFile = options.inactiveFile;
		this.cliPresence = options.cliPresence ?? defaultCliPresence;
		for (const d of this.loadInactive()) this.previous.set(d.harness, d);
		if (this.previous.size)
			this.snapshot = {
				...this.snapshot,
				providers: [...builtinProviders, ...this.previous.values()],
			};
	}

	private loadInactive(): ProviderDescriptor[] {
		if (!this.inactiveFile) return [];
		try {
			const parsed = JSON.parse(readFileSync(this.inactiveFile, "utf8"));
			if (!Array.isArray(parsed)) return [];
			const seen = new Set<string>();
			return parsed
				.slice(0, MAX_INACTIVE)
				.map(pickInactive)
				.filter((d): d is ProviderDescriptor => {
					if (!d || seen.has(d.harness)) return false;
					seen.add(d.harness);
					return true;
				});
		} catch {
			return [];
		}
	}

	private saveInactive() {
		if (!this.inactiveFile) return;
		try {
			const entries = [...this.previous.values()].slice(-MAX_INACTIVE);
			const text = `${JSON.stringify(entries)}\n`;
			mkdirSync(dirname(this.inactiveFile), { recursive: true });
			const tmp = `${this.inactiveFile}.${process.pid}.tmp`;
			writeFileSync(tmp, text);
			renameSync(tmp, this.inactiveFile);
		} catch {}
	}

	bind(
		builtins: HarnessRegistry,
		create: (entry: InstalledProvider) => HarnessFactory,
	) {
		this.builtins = new Map(builtins);
		this.factory = create;
		this.publish(this.active);
		return this.harnesses;
	}

	private publish(packages: Map<string, InstalledProvider>) {
		const next = new Map(this.builtins);
		if (this.factory)
			for (const pkg of packages.values()) {
				if (!next.has(pkg.manifest.harness))
					next.set(pkg.manifest.harness, this.factory(pkg));
			}
		this.harnesses.clear();
		for (const [key, value] of next) this.harnesses.set(key, value);
	}

	apply(installed: InstalledProvider[], catalog: InstalledProvider[]) {
		const cliProblems = new Map<string, "missing" | "unsupported">();
		for (const pkg of installed) {
			if (!pkg.enabled || !needsVendorCli(pkg)) continue;
			let present: ReturnType<CliPresence>;
			try {
				present = this.cliPresence(pkg);
			} catch {
				present = undefined;
			}
			if (present === false || present === "missing")
				cliProblems.set(pkg.manifest.harness, "missing");
			else if (present === "unsupported")
				cliProblems.set(pkg.manifest.harness, "unsupported");
		}
		const revision = createHash("sha256")
			.update(
				JSON.stringify([
					[installed, catalog].map((entries) =>
						entries.map((p) => [p.manifest.id, p.digest, p.enabled]),
					),
					[...cliProblems.entries()].sort(),
				]),
			)
			.digest("hex");
		if (this.snapshot.revision === revision) return false;
		const next = new Map<string, InstalledProvider>();
		const providers: ProviderDescriptor[] = [...builtinProviders];
		const seen = new Set<string>();
		const harnesses = new Set<string>();
		let inactiveChanged = false;
		for (const pkg of installed) {
			if (!validOwnership(pkg)) continue;
			const { id, harness } = pkg.manifest;
			if (seen.has(id) || harnesses.has(harness)) continue;
			seen.add(id);
			harnesses.add(harness);
			const problem = cliProblems.get(harness);
			const d = describe(pkg, "installed", problem);
			providers.push(d);
			const inactive: ProviderDescriptor = {
				...d,
				state: "unavailable",
				detail: undefined,
			};
			if (
				JSON.stringify(this.previous.get(harness)) !== JSON.stringify(inactive)
			) {
				this.previous.set(harness, inactive);
				inactiveChanged = true;
			}
			if (pkg.enabled && !problem) next.set(harness, pkg);
		}
		for (const d of this.previous.values())
			if (!harnesses.has(d.harness) && !seen.has(d.id)) providers.push(d);
		const seenVersions = new Set<string>();
		for (const pkg of catalog) {
			if (
				!validOwnership(pkg) ||
				seenVersions.has(pkg.digest) ||
				installed.some((i) => i.digest === pkg.digest)
			)
				continue;
			seenVersions.add(pkg.digest);
			providers.push(describe(pkg, "catalog"));
		}
		if (inactiveChanged) this.saveInactive();
		this.publish(next);
		this.active = next;
		this.snapshot = { revision, providers, canManage: false };
		return true;
	}
}
