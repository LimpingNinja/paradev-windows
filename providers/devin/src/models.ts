import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { fusionFacets } from "./fusion";

const execFileAsync = promisify(execFile);

export const DEVIN_MODELS_LIST_ARGS = [
	"models",
	"list",
	"--format",
	"json",
	"--process-model",
	"in-process",
] as const;

export const DEVIN_MODEL_FLAG = "--model";

export const DEVIN_EFFORTS: readonly { id: string; label: string }[] = [
	{ id: "none", label: "None" },
	{ id: "minimal", label: "Minimal" },
	{ id: "low", label: "Low" },
	{ id: "medium", label: "Medium" },
	{ id: "high", label: "High" },
	{ id: "xhigh", label: "XHigh" },
	{ id: "max", label: "Max" },
];

/** Bundled choices shown until ACP discovery reports the account's models. */
export const DEVIN_FALLBACK_MODELS: readonly { id: string; label: string }[] = [
	{ id: "adaptive", label: "Adaptive" },
	{ id: "swe-2-1-medium", label: "SWE-2.1" },
	{ id: "swe-2-high", label: "SWE-2" },
	{ id: "swe-2-flash-medium", label: "SWE-2 Flash" },
	{ id: "claude-fable-5-2-medium", label: "Claude Fable 5.2" },
	{ id: "claude-opus-5-5-medium", label: "Claude Opus 5.5" },
	{ id: "gpt-6-3-astra-medium", label: "GPT-6.3 Astra" },
];

export type DevinEffort = { id: string; label: string; model?: string };

export type DevinModel = {
	id: string;
	label: string;
	description?: string;
	efforts?: DevinEffort[];
	facets?: { role: string; value: string }[];
	supportsImages?: boolean;
	metadata?: {
		provider?: string;
		family?: string;
		contextWindow?: number;
		outputLimit?: number;
	};
};

export type DevinCatalog = {
	models: DevinModel[];
	defaultModel?: string;
	defaultEffort?: string;
	availability: "reported" | "unknown";
};

export type DevinAcpCatalog = {
	models: DevinModel[];
	defaultModel?: string;
	defaultEffort?: string;
	defaultEfforts?: DevinEffort[];
};

const DEFAULT_ALIAS_MODEL_ID = "default";

const variantSchema = z.object({
	model_uid: z.string().regex(/^[a-z0-9][\w.:/+@-]{0,199}$/i),
	label: z.string().min(1),
	description: z.string().optional(),
	max_context_tokens: z.number().positive().optional(),
	max_output_tokens: z.number().positive().optional(),
});

const listingSchema = z.object({
	families: z.array(
		z.object({
			family_label: z.string().optional(),
			variants: z.array(variantSchema.nullable().catch(null)),
		}),
	),
});

type Variant = z.infer<typeof variantSchema>;

// Fusion's second model has its own level. Preserve it, speed and context size.
function variantKey(id: string) {
	const primary = id.split("-sidekick-", 1)[0] ?? id;
	const level = /-(none|minimal|low|medium|high|xhigh|max)(?=-|$)/.exec(
		primary,
	);
	return { key: level ? id.replace(level[0], "") : id, level: level?.[1] };
}

function groupVariants(variants: Variant[]) {
	const groups = new Map<string, Variant[]>();
	for (const variant of variants) {
		const { key } = variantKey(variant.model_uid);
		const group = groups.get(key);
		if (group) group.push(variant);
		else groups.set(key, [variant]);
	}
	return groups;
}

function variantEfforts(
	members: Variant[],
	surface: "chat" | "terminal",
): DevinEffort[] {
	const variants = new Map<string, string>();
	for (const member of members) {
		const level =
			variantKey(member.model_uid).level ??
			(member.model_uid.includes("-sidekick-")
				? undefined
				: /\b(High|Max)\b/i.exec(member.label)?.[1]?.toLowerCase());
		if (level) variants.set(level, member.model_uid);
	}
	return DEVIN_EFFORTS.flatMap(({ id, label }) => {
		const model = variants.get(id);
		return model
			? [{ id, label, ...(surface === "terminal" ? { model } : {}) }]
			: [];
	});
}

function withFacets(model: DevinModel): DevinModel {
	const facets = fusionFacets(model.id, model.label);
	return facets ? { ...model, facets } : model;
}

function withoutLeadEffort(id: string, label: string): string {
	const level = variantKey(id).level;
	const effort = level
		? new RegExp(`\\s+${level}\\b`, "i")
		: /\s+(High|Max)\b/i;
	if (!id.includes("-sidekick-")) return label.replace(effort, "");
	const separator = label.search(/\s+\+\s+/);
	if (separator < 0) return label;
	return label.slice(0, separator).replace(effort, "") + label.slice(separator);
}

function devinModels(
	output: string,
	surface: "chat" | "terminal",
	acp: DevinModel[],
): DevinModel[] {
	const listing = listingSchema.parse(JSON.parse(output));
	const bases = new Map(acp.map((model) => [model.id, model]));
	const byId = new Map<string, DevinModel>();
	for (const family of listing.families) {
		for (const members of groupVariants(
			family.variants.filter((v) => v !== null),
		).values()) {
			const chosen =
				members.find((member) => bases.has(member.model_uid)) ??
				members.find(
					(member) => variantKey(member.model_uid).level === "medium",
				) ??
				members[0];
			if (!chosen) continue;
			const id = chosen.model_uid;
			const base = bases.get(id);
			if (!base && surface === "chat") continue;
			const efforts = variantEfforts(members, surface);
			const label = base?.label ?? chosen.label;
			byId.set(
				id,
				withFacets({
					...base,
					id,
					label: efforts.length ? withoutLeadEffort(id, label) : label,
					...((base?.description ?? chosen.description)
						? { description: base?.description ?? chosen.description }
						: {}),
					metadata: {
						provider: "devin",
						family: family.family_label,
						contextWindow: chosen.max_context_tokens,
						outputLimit: chosen.max_output_tokens,
					},
					...(efforts.length ? { efforts } : {}),
				}),
			);
		}
	}
	const models = acp.map((model) => byId.get(model.id) ?? withFacets(model));
	if (surface === "chat") return models;
	const seen = new Set<string>();
	return [...models, ...byId.values()].filter((model) => {
		if (seen.has(model.id)) return false;
		seen.add(model.id);
		return true;
	});
}

export function mergeDevinCatalog(
	surface: "chat" | "terminal",
	acp: DevinAcpCatalog | undefined,
	output: string | undefined,
): DevinCatalog {
	const reported = acp?.models.some(
		(m) => m.id && m.id !== DEFAULT_ALIAS_MODEL_ID,
	)
		? acp
		: undefined;
	const fallback: DevinModel[] = DEVIN_FALLBACK_MODELS.map((model) => ({
		...model,
	}));
	let models: DevinModel[] =
		reported?.models ?? (surface === "chat" ? fallback : []);
	if (output) {
		try {
			models = devinModels(output, surface, models.map(withFacets));
		} catch {}
	} else {
		models = models.map(withFacets);
	}
	const defaultEfforts = reported?.defaultEfforts;
	if (surface === "chat" && defaultEfforts?.length) {
		const allowed = new Set(defaultEfforts.map((e) => e.id));
		models = models.map((model) => {
			const efforts = model.efforts?.filter((e) => allowed.has(e.id));
			return {
				...model,
				efforts: efforts?.length ? efforts : defaultEfforts,
			};
		});
	}
	const selected = models.find((m) => m.id === reported?.defaultModel);
	return {
		models: models.length ? models : fallback,
		...(selected ? { defaultModel: selected.id } : {}),
		...(reported?.defaultEffort
			? { defaultEffort: reported.defaultEffort }
			: {}),
		availability:
			reported || (surface === "terminal" && models.length)
				? "reported"
				: "unknown",
	};
}

export function devinTerminalModelArgs(
	model: string | undefined,
	effort?: string,
	reported?: readonly DevinEffort[],
): string[] {
	if (!model) return [];
	const sibling = reported?.find((option) => option.id === effort)?.model;
	return [DEVIN_MODEL_FLAG, sibling ?? model];
}

export function devinTerminalEffortArgs(): string[] {
	return [];
}

export type DevinExecRunner = (
	command: string,
	args: string[],
	options: {
		env?: NodeJS.ProcessEnv;
		cwd: string;
		windowsHide: boolean;
		maxBuffer: number;
		timeout: number;
		signal?: AbortSignal;
	},
) => Promise<{ stdout: string }>;

const defaultRunner: DevinExecRunner = async (command, args, options) => {
	const { stdout } = await execFileAsync(command, args, options);
	return { stdout: stdout.toString() };
};

export async function listDevinCliModels(options: {
	command: string;
	env?: NodeJS.ProcessEnv;
	cwd: string;
	signal?: AbortSignal;
	runner?: DevinExecRunner;
}): Promise<string> {
	const runner = options.runner ?? defaultRunner;
	const { stdout } = await runner(
		options.command,
		[...DEVIN_MODELS_LIST_ARGS],
		{
			env: options.env,
			cwd: options.cwd,
			windowsHide: true,
			maxBuffer: 8 * 1024 * 1024,
			timeout: 15_000,
			signal: options.signal,
		},
	);
	return stdout;
}

export async function discoverDevinCatalog(options: {
	command: string;
	env?: NodeJS.ProcessEnv;
	cwd: string;
	surface?: "chat" | "terminal";
	signal?: AbortSignal;
	discoverAcp?: () => Promise<DevinAcpCatalog | undefined>;
	runner?: DevinExecRunner;
}): Promise<DevinCatalog> {
	const surface = options.surface ?? "chat";
	const [acp, listing] = await Promise.allSettled([
		surface === "chat" && options.discoverAcp
			? options.discoverAcp()
			: Promise.resolve(undefined),
		listDevinCliModels(options),
	]);
	return mergeDevinCatalog(
		surface,
		acp.status === "fulfilled" ? acp.value : undefined,
		listing.status === "fulfilled" ? listing.value : undefined,
	);
}
