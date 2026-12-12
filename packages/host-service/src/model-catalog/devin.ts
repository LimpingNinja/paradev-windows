import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
	type AgentModelCatalog,
	type CatalogModel,
	DEFAULT_ALIAS_MODEL_ID,
	getAgentEffortSupport,
	getAgentModelSupport,
	uniqueModels,
} from "@superset/shared/agent-models";
import { z } from "zod";

const execFileAsync = promisify(execFile);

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
const levels = getAgentEffortSupport("devin")?.efforts ?? [];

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

function variantEfforts(members: Variant[], surface: "chat" | "terminal") {
	const variants = new Map<string, string>();
	for (const member of members) {
		const level =
			variantKey(member.model_uid).level ??
			(member.model_uid.includes("-sidekick-")
				? undefined
				: /\b(High|Max)\b/i.exec(member.label)?.[1]?.toLowerCase());
		if (level) variants.set(level, member.model_uid);
	}
	return levels.flatMap(({ id, label }) => {
		const model = variants.get(id);
		return model
			? [{ id, label, ...(surface === "terminal" ? { model } : {}) }]
			: [];
	});
}

function devinModels(
	output: string,
	surface: "chat" | "terminal",
	acp: CatalogModel[],
): CatalogModel[] {
	const listing = listingSchema.parse(JSON.parse(output));
	const bases = new Map(acp.map((model) => [model.id, model]));
	const byId = new Map<string, CatalogModel>();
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
			byId.set(id, {
				...base,
				id,
				label: efforts.length
					? label.replace(/\s+(None|Minimal|Low|Medium|High|XHigh|Max)\b/i, "")
					: label,
				description: base?.description ?? chosen.description,
				metadata: {
					provider: "devin",
					family: family.family_label,
					contextWindow: chosen.max_context_tokens,
					outputLimit: chosen.max_output_tokens,
				},
				...(efforts.length ? { efforts } : {}),
			});
		}
	}
	const models = acp.map((model) => byId.get(model.id) ?? model);
	return surface === "chat"
		? models
		: uniqueModels([...models, ...byId.values()]);
}

type AcpCatalog = Omit<AgentModelCatalog, "availability"> & {
	defaultEfforts?: CatalogModel["efforts"];
};

export function mergeDevinCatalog(
	surface: "chat" | "terminal",
	acp: AcpCatalog | undefined,
	output: string | undefined,
): AgentModelCatalog {
	const reported = acp?.models.some(
		(m) => m.id && m.id !== DEFAULT_ALIAS_MODEL_ID,
	)
		? acp
		: undefined;
	const fallback = getAgentModelSupport("devin")?.models ?? [];
	let models: CatalogModel[] =
		reported?.models ?? (surface === "chat" ? fallback : []);
	if (output) {
		try {
			models = devinModels(output, surface, models);
		} catch {}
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
	const selected = models.find((m) => m.id === reported?.defaultModel?.id);
	return {
		...reported,
		...(selected
			? { defaultModel: { id: selected.id, label: selected.label } }
			: {}),
		models: models.length ? models : fallback,
		availability:
			reported || (surface === "terminal" && models.length)
				? "reported"
				: "unknown",
	};
}

export async function discoverDevinCatalog(
	launch: { command: string; env: NodeJS.ProcessEnv; cwd: string },
	surface: "chat" | "terminal",
	signal: AbortSignal,
	discoverAcp: () => Promise<AcpCatalog>,
): Promise<AgentModelCatalog> {
	const [acp, listing] = await Promise.allSettled([
		surface === "chat" ? discoverAcp() : Promise.resolve(undefined),
		execFileAsync(
			launch.command,
			["models", "list", "--format", "json", "--process-model", "in-process"],
			{
				env: launch.env,
				cwd: launch.cwd,
				windowsHide: true,
				maxBuffer: 8 * 1024 * 1024,
				timeout: 15_000,
				signal,
			},
		),
	]);
	return mergeDevinCatalog(
		surface,
		acp.status === "fulfilled" ? acp.value : undefined,
		listing.status === "fulfilled" ? listing.value.stdout : undefined,
	);
}
