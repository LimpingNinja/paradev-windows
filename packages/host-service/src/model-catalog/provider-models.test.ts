import { expect, test } from "bun:test";
import type {
	ProviderDescriptor,
	ProviderManifest,
} from "@superset/shared/chat-providers";
import {
	type DescriptorWithTerminal,
	discoverProviderModels,
	findInstalledProvider,
	providerCatalogToAgentCatalog,
	resolveTerminalSupport,
	staticCatalogForDescriptor,
	terminalSupportFromDescriptor,
} from "./provider-models";

const descriptor: ProviderDescriptor = {
	id: "example.studio",
	harness: "example-studio",
	label: "Example Studio",
	version: "1.3.0",
	description: "Example",
	publisher: "example",
	capabilities: ["chat", "models", "quota"],
	access: ["workspace", "usage"],
	binary: "example",
	models: [{ id: "static-1", label: "Static One" }],
	efforts: [{ id: "deep", label: "Deep" }],
	source: "installed",
	state: "ready",
	digest: "digest-1",
};

test("provider catalog keeps custom efforts, facets and image support", () => {
	const catalog = providerCatalogToAgentCatalog({
		availability: "reported",
		defaultModel: "fusion-1",
		defaultEffort: "deep",
		models: [
			{
				id: "fusion-1",
				label: "Fusion One",
				description: "Lead plus sidekick",
				efforts: [
					{ id: "deep", label: "Deep" },
					{ id: "fast", label: "Fast" },
				],
				facets: [
					{ role: "lead", value: "fusion-1" },
					{ role: "sidekick", value: "mini-1" },
					{ role: "lead", value: "fusion-1" },
				],
				supportsImages: true,
			},
			{ id: "fusion-1", label: "Duplicate" },
			{ id: "", label: "Broken" },
		],
	});
	expect(catalog.models).toEqual([
		{
			id: "fusion-1",
			label: "Fusion One",
			description: "Lead plus sidekick",
			efforts: [
				{ id: "deep", label: "Deep" },
				{ id: "fast", label: "Fast" },
			],
			facets: [
				{ role: "lead", value: "fusion-1" },
				{ role: "sidekick", value: "mini-1" },
			],
			supportsImages: true,
		},
	]);
	expect(catalog.defaultModel).toEqual({
		id: "fusion-1",
		label: "Fusion One",
	});
	expect(catalog.defaultEffort).toEqual({ id: "deep", label: "Deep" });
	expect(catalog.defaultEfforts).toEqual([
		{ id: "deep", label: "Deep" },
		{ id: "fast", label: "Fast" },
	]);
	expect(catalog.availability).toBe("reported");
});

test("static descriptor catalog is the unknown-availability fallback", () => {
	expect(staticCatalogForDescriptor(descriptor)).toEqual({
		models: [{ id: "static-1", label: "Static One" }],
		availability: "unknown",
		defaultEfforts: [{ id: "deep", label: "Deep" }],
	});
});

test("only installed ready providers with the models capability match", () => {
	expect(
		findInstalledProvider([descriptor], "example.studio", undefined, "models")
			?.id,
	).toBe("example.studio");
	expect(
		findInstalledProvider(
			[{ ...descriptor, source: "catalog", state: "available" }],
			"example.studio",
			undefined,
			"models",
		),
	).toBeUndefined();
	expect(
		findInstalledProvider(
			[{ ...descriptor, state: "disabled" }],
			"example.studio",
			undefined,
			"models",
		),
	).toBeUndefined();
	expect(
		findInstalledProvider(
			[{ ...descriptor, capabilities: ["chat"] }],
			"example.studio",
			undefined,
			"models",
		),
	).toBeUndefined();
	expect(
		findInstalledProvider([descriptor], "other", "example-studio", "models")
			?.id,
	).toBe("example.studio");
});

test("discovery falls back to static models when the worker gives none or fails", async () => {
	const db = {} as never;
	const options = {
		harness: "example-studio",
		cwd: "/tmp",
		scopeId: "",
		sessionId: "discovery",
	};
	const snapshot = () => ({
		revision: "rev-1",
		providers: [descriptor],
	});
	const empty = await discoverProviderModels(db, descriptor, options, {
		providerSnapshot: snapshot,
		providerForPreset: () => descriptor,
		providerModels: async () => undefined,
	});
	expect(empty.availability).toBe("unknown");
	expect(empty.models).toEqual([{ id: "static-1", label: "Static One" }]);

	const failing = await discoverProviderModels(db, descriptor, options, {
		providerSnapshot: snapshot,
		providerForPreset: () => descriptor,
		providerModels: async () => {
			throw new Error("worker down");
		},
	});
	expect(failing.models).toEqual([{ id: "static-1", label: "Static One" }]);
});

test("a generation change during discovery discards the late result", async () => {
	const db = {} as never;
	let revision = "rev-1";
	const catalog = await discoverProviderModels(
		db,
		descriptor,
		{ harness: "example-studio", cwd: "/tmp", scopeId: "", sessionId: "s" },
		{
			providerSnapshot: () => ({
				revision,
				providers: [descriptor],
			}),
			providerForPreset: () => descriptor,
			providerModels: async () => {
				revision = "rev-2";
				return {
					availability: "reported" as const,
					models: [{ id: "late", label: "Late" }],
				};
			},
		},
	);
	expect(catalog.availability).toBe("unknown");
	expect(catalog.models).toEqual([{ id: "static-1", label: "Static One" }]);
});

test("terminal support comes from the descriptor terminal block", () => {
	const terminalDescriptor: DescriptorWithTerminal = {
		...descriptor,
		capabilities: ["chat", "terminal", "models"],
		terminal: {
			args: [],
			modelFlag: "--studio-model",
			effortFlag: "--depth",
			modeFlag: "--access",
			modes: [{ id: "full", label: "Full", value: "unrestricted" }],
		},
	};
	const support = terminalSupportFromDescriptor(terminalDescriptor, []);
	expect(support?.modelFlag).toBe("--studio-model");
	expect(support?.effortFlag).toBe("--depth");
	expect(support?.modes).toEqual([
		{ id: "full", label: "Full", args: ["--access", "unrestricted"] },
	]);
	expect(support?.models).toEqual([{ id: "static-1", label: "Static One" }]);
	expect(support?.acceptsUnlistedModels).toBe(true);
});

test("terminal support falls back to the installed manifest with the same digest", () => {
	const terminalDescriptor: DescriptorWithTerminal = {
		...descriptor,
		capabilities: ["chat", "terminal", "models"],
	};
	const manifest: ProviderManifest = {
		format: 1,
		api: 1,
		id: "example.studio",
		harness: "example-studio",
		version: "1.3.0",
		label: "Example Studio",
		description: "Example",
		publisher: "example",
		binary: "example",
		capabilities: ["chat", "terminal", "models"],
		access: ["workspace"],
		engine: { kind: "worker", entry: "worker.mjs" },
		terminal: { args: [], modelFlag: "--model" },
	};
	const installed = [{ manifest, digest: "digest-1", enabled: true }];
	expect(
		terminalSupportFromDescriptor(terminalDescriptor, installed)?.modelFlag,
	).toBe("--model");
	// A different or disabled package must not supply launch flags.
	expect(
		terminalSupportFromDescriptor(terminalDescriptor, [
			{ manifest, digest: "digest-2", enabled: true },
		]),
	).toBeUndefined();
	expect(
		terminalSupportFromDescriptor(terminalDescriptor, [
			{ manifest, digest: "digest-1", enabled: false },
		]),
	).toBeUndefined();
	expect(resolveTerminalSupport([terminalDescriptor], "example.studio", installed)?.presetId).toBe("example.studio");
	expect(resolveTerminalSupport([terminalDescriptor], "other", installed)).toBeUndefined();
});

test("chat-only, catalog, and disabled providers get no terminal support", () => {
	const base: DescriptorWithTerminal = {
		...descriptor,
		capabilities: ["chat", "terminal", "models"],
		terminal: { args: [], modelFlag: "--model" },
	};
	expect(
		terminalSupportFromDescriptor(
			{ ...base, capabilities: ["chat", "models"] },
			[],
		),
	).toBeUndefined();
	expect(
		terminalSupportFromDescriptor(
			{ ...base, source: "catalog", state: "available" },
			[],
		),
	).toBeUndefined();
	expect(
		terminalSupportFromDescriptor({ ...base, state: "disabled" }, []),
	).toBeUndefined();
	expect(
		findInstalledProvider([base], "example.studio", undefined, "terminal")
			?.id,
	).toBe("example.studio");
});

test("worker models for an installed provider are reported", async () => {
	const db = {} as never;
	const catalog = await discoverProviderModels(
		db,
		descriptor,
		{ harness: "ignored", cwd: "/tmp", scopeId: "", sessionId: "s" },
		{
			providerSnapshot: () => ({
				revision: "rev-1",
				providers: [descriptor],
			}),
			providerForPreset: () => descriptor,
			providerModels: async (_db, options) => {
				expect(options.harness).toBe("example-studio");
				return {
					availability: "reported" as const,
					models: [{ id: "live-1", label: "Live One" }],
				};
			},
		},
	);
	expect(catalog).toMatchObject({
		availability: "reported",
		models: [{ id: "live-1", label: "Live One" }],
	});
});
