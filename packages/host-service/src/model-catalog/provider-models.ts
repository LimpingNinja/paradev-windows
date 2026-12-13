import { readProviderStore } from "@superset/agent-setup";
import type {
	AgentModelCatalog,
	CatalogModel,
	ProviderTerminalMetadata,
	TerminalLaunchSupport,
} from "@superset/shared/agent-models";
import {
	terminalSupportFromProvider,
	uniqueModels,
} from "@superset/shared/agent-models";
import type {
	ProviderCatalog,
	ProviderDescriptor,
	ProviderManifest,
	ProviderModel,
} from "@superset/shared/chat-providers";
import type { HostDb } from "../db";

export type ProviderModelFacet = { role: string; value: string };

export type ProviderCatalogModel = CatalogModel & {
	facets?: ProviderModelFacet[];
	supportsImages?: boolean;
};

export type ProviderCatalogResult = Omit<AgentModelCatalog, "models"> & {
	models: ProviderCatalogModel[];
};

export interface ProviderRegistryModule {
	providerSnapshot(db: HostDb): {
		revision: string;
		providers: ProviderDescriptor[];
	};
	providerForPreset(db: HostDb, id: string): ProviderDescriptor | undefined;
	providerModels(
		db: HostDb,
		options: {
			harness: string;
			cwd: string;
			scopeId: string;
			sessionId: string;
			agentConfigId?: string;
			/** Which surface the catalog is for; workers may report terminal-only effort ladders. */
			surface?: "chat" | "terminal";
		},
	): Promise<ProviderCatalog | undefined>;
}

let registryPromise: Promise<ProviderRegistryModule | undefined> | undefined;

export function loadProviderRegistry(): Promise<
	ProviderRegistryModule | undefined
> {
	registryPromise ??= (async () => {
		try {
			const loaded: unknown = await import("../chat-v3/providers/index.ts");
			const candidate = loaded as Partial<ProviderRegistryModule>;
			if (
				typeof candidate.providerSnapshot !== "function" ||
				typeof candidate.providerForPreset !== "function" ||
				typeof candidate.providerModels !== "function"
			)
				return undefined;
			return candidate as ProviderRegistryModule;
		} catch {
			registryPromise = undefined;
			return undefined;
		}
	})();
	return registryPromise;
}

export function isInstalledReady(
	descriptor: ProviderDescriptor | undefined,
	capability: "models" | "terminal",
): descriptor is ProviderDescriptor {
	return (
		descriptor?.source === "installed" &&
		descriptor.state === "ready" &&
		descriptor.capabilities.includes(capability)
	);
}

export function findInstalledProvider(
	providers: readonly ProviderDescriptor[],
	presetId: string,
	harness: string | undefined,
	capability: "models" | "terminal",
): ProviderDescriptor | undefined {
	return providers.find(
		(provider) =>
			(provider.id === presetId || provider.harness === harness) &&
			isInstalledReady(provider, capability),
	);
}

/** A descriptor once the snapshot carries the manifest's terminal block. */
export type DescriptorWithTerminal = ProviderDescriptor & {
	terminal?: ProviderTerminalMetadata["terminal"];
};

export type InstalledManifestEntry = {
	manifest: ProviderManifest;
	digest: string;
	enabled: boolean;
};

function manifestTerminal(
	terminal: ProviderManifest["terminal"],
): ProviderTerminalMetadata["terminal"] {
	if (!terminal) return undefined;
	// Forward-compatible: effort and mode fields join the manifest schema
	// additively, and pass through here without a host change.
	const extra = terminal as ProviderManifest["terminal"] &
		NonNullable<ProviderTerminalMetadata["terminal"]>;
	return {
		...(terminal.modelFlag ? { modelFlag: terminal.modelFlag } : {}),
		...(extra.modelEnv ? { modelEnv: extra.modelEnv } : {}),
		...(extra.effortFlag !== undefined ? { effortFlag: extra.effortFlag } : {}),
		...(extra.effortValuePrefix
			? { effortValuePrefix: extra.effortValuePrefix }
			: {}),
		...(terminal.modeFlag ? { modeFlag: terminal.modeFlag } : {}),
		...(extra.modes ? { modes: extra.modes } : {}),
		...(extra.modelVariants ? { modelVariants: extra.modelVariants } : {}),
		...(extra.requiresModel ? { requiresModel: true } : {}),
	};
}

function installedManifestTerminal(
	descriptor: ProviderDescriptor,
	installed: readonly InstalledManifestEntry[] | undefined,
): ProviderTerminalMetadata["terminal"] {
	let entries: readonly InstalledManifestEntry[] | undefined = installed;
	if (!entries) {
		try {
			entries = readProviderStore();
		} catch {
			return undefined;
		}
	}
	const entry = entries.find(
		(candidate) =>
			candidate.enabled &&
			candidate.manifest.id === descriptor.id &&
			candidate.digest === descriptor.digest,
	);
	return manifestTerminal(entry?.manifest.terminal);
}

/**
 * Terminal launch support for one installed provider descriptor. The
 * descriptor carries the static models and efforts; the launch flags come
 * from the manifest's terminal block (on the descriptor once the snapshot
 * carries it, otherwise from the installed package with the same digest).
 * Chat-only, catalog, and not-ready providers get no terminal support.
 */
export function terminalSupportFromDescriptor(
	descriptor: DescriptorWithTerminal | undefined,
	installed?: readonly InstalledManifestEntry[],
): TerminalLaunchSupport | undefined {
	if (!isInstalledReady(descriptor, "terminal")) return undefined;
	const terminal =
		descriptor.terminal ?? installedManifestTerminal(descriptor, installed);
	if (!terminal) return undefined;
	return terminalSupportFromProvider({
		id: descriptor.id,
		capabilities: descriptor.capabilities,
		models: descriptor.models,
		efforts: descriptor.efforts,
		terminal,
	});
}

export function resolveTerminalSupport(
	providers: readonly DescriptorWithTerminal[] | undefined,
	presetId: string,
	installed?: readonly InstalledManifestEntry[],
): TerminalLaunchSupport | undefined {
	const descriptor = providers?.find((provider) => provider.id === presetId);
	return terminalSupportFromDescriptor(descriptor, installed);
}

function cleanFacets(
	facets: ProviderModel["facets"],
): ProviderModelFacet[] | undefined {
	if (!facets?.length) return undefined;
	const seen = new Set<string>();
	const cleaned: ProviderModelFacet[] = [];
	for (const facet of facets.slice(0, 32)) {
		if (
			typeof facet?.role !== "string" ||
			typeof facet?.value !== "string" ||
			!facet.role ||
			!facet.value
		)
			continue;
		const key = `${facet.role}\n${facet.value}`;
		if (seen.has(key)) continue;
		seen.add(key);
		cleaned.push({ role: facet.role, value: facet.value });
	}
	return cleaned.length ? cleaned : undefined;
}

export function providerModelToCatalogModel(
	model: ProviderModel,
): ProviderCatalogModel | undefined {
	if (
		typeof model?.id !== "string" ||
		!model.id ||
		Array.from(model.id).some(
			(char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
		)
	)
		return undefined;
	const efforts = model.efforts
		?.filter(
			(effort) =>
				typeof effort?.id === "string" &&
				!!effort.id &&
				typeof effort?.label === "string" &&
				!!effort.label,
		)
		.slice(0, 50)
		.map((effort) => {
			const model = (effort as unknown as { model?: unknown }).model;
			return {
				id: effort.id,
				label: effort.label,
				...(typeof model === "string" && model ? { model } : {}),
			};
		});
	const facets = cleanFacets(model.facets);
	return {
		id: model.id,
		label:
			typeof model.label === "string" && model.label ? model.label : model.id,
		...(typeof model.description === "string" && model.description
			? { description: model.description }
			: {}),
		...(efforts?.length ? { efforts } : {}),
		...(facets ? { facets } : {}),
		...(typeof model.supportsImages === "boolean"
			? { supportsImages: model.supportsImages }
			: {}),
	};
}

export function providerCatalogToAgentCatalog(
	catalog: ProviderCatalog,
): ProviderCatalogResult {
	const models = uniqueModels(
		(catalog.models ?? [])
			.slice(0, 1000)
			.map(providerModelToCatalogModel)
			.filter((model): model is ProviderCatalogModel => model !== undefined),
	) as ProviderCatalogModel[];
	const defaultModel =
		catalog.defaultModel !== undefined
			? models.find((model) => model.id === catalog.defaultModel)
			: undefined;
	const defaultEffortId = catalog.defaultEffort;
	const result: ProviderCatalogResult = {
		models,
		availability: catalog.availability === "reported" ? "reported" : "unknown",
		...(defaultModel
			? {
					defaultModel: {
						id: defaultModel.id,
						label: defaultModel.label,
					},
				}
			: {}),
		...(defaultModel?.efforts?.length
			? { defaultEfforts: defaultModel.efforts }
			: {}),
	};
	if (defaultEffortId) {
		const effort =
			defaultModel?.efforts?.find((entry) => entry.id === defaultEffortId) ??
			models
				.flatMap((model) => model.efforts ?? [])
				.find((entry) => entry.id === defaultEffortId);
		if (effort) result.defaultEffort = { id: effort.id, label: effort.label };
	}
	return result;
}

export function staticCatalogForDescriptor(
	descriptor: ProviderDescriptor,
): ProviderCatalogResult {
	const models: ProviderCatalogModel[] = (descriptor.models ?? []).map(
		(model) => ({ id: model.id, label: model.label }),
	);
	const efforts = (descriptor.efforts ?? []).map((effort) => ({
		id: effort.id,
		label: effort.label,
	}));
	return {
		models: uniqueModels(models) as ProviderCatalogModel[],
		availability: "unknown",
		...(efforts.length ? { defaultEfforts: efforts } : {}),
	};
}

export async function discoverProviderModels(
	db: HostDb,
	descriptor: ProviderDescriptor,
	options: {
		harness: string;
		cwd: string;
		scopeId: string;
		sessionId: string;
		agentConfigId?: string;
		surface?: "chat" | "terminal";
	},
	registry?: ProviderRegistryModule,
): Promise<ProviderCatalogResult> {
	const active = registry ?? (await loadProviderRegistry());
	if (!active) return staticCatalogForDescriptor(descriptor);
	const generationBefore = active.providerSnapshot(db).revision;
	try {
		const catalog = await active.providerModels(db, {
			...options,
			harness: descriptor.harness,
		});
		const generationAfter = active.providerSnapshot(db).revision;
		if (generationBefore !== generationAfter) {
			return staticCatalogForDescriptor(descriptor);
		}
		if (!catalog) return staticCatalogForDescriptor(descriptor);
		return providerCatalogToAgentCatalog(catalog);
	} catch (error) {
		console.warn("[model-discovery] provider models failed", {
			provider: descriptor.id,
			error,
		});
		return staticCatalogForDescriptor(descriptor);
	}
}

export async function resolveInstalledProvider(
	db: HostDb,
	presetId: string,
	harness: string | undefined,
	registry?: ProviderRegistryModule,
	capability: "models" | "terminal" = "models",
): Promise<
	| {
			descriptor: ProviderDescriptor;
			registry: ProviderRegistryModule;
			revision: string;
	  }
	| undefined
> {
	const active = registry ?? (await loadProviderRegistry());
	if (!active) return undefined;
	try {
		const snapshot = active.providerSnapshot(db);
		const descriptor =
			findInstalledProvider(
				snapshot.providers,
				presetId,
				harness,
				capability,
			) ??
			(() => {
				const found = active.providerForPreset(db, presetId);
				return isInstalledReady(found, capability) ? found : undefined;
			})();
		if (!descriptor) return undefined;
		return { descriptor, registry: active, revision: snapshot.revision };
	} catch {
		return undefined;
	}
}
