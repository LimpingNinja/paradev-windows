import { z } from "zod";

const name = z
	.string()
	.regex(/^[a-z][a-z0-9-]{0,47}(?:\.[a-z0-9-]+)*$/)
	.max(80);
const arg = z
	.string()
	.max(1024)
	.refine((value) => !value.includes("\0"));
const binary = z.string().regex(/^[\w][\w.-]{0,100}$/);
const label = z.string().trim().min(1).max(160);
const choice = z.object({ id: z.string().min(1).max(256), label });
export const permissionLevelSchema = z.enum([
	"read-only",
	"ask",
	"auto",
	"full",
]);
export type PermissionLevel = z.infer<typeof permissionLevelSchema>;
const mode = choice.extend({
	fullAccess: z.literal(true).optional(),
	/** What this mode may do without asking; absent means the host cannot prove it. */
	permissionLevel: permissionLevelSchema.optional(),
});
export const providerManifestSchema = z
	.strictObject({
		format: z.literal(1),
		api: z.literal(1),
		id: name,
		harness: name,
		version: z
			.string()
			.regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
			.max(32),
		label,
		description: z.string().max(1000),
		publisher: name,
		binary,
		minVersion: z.string().max(40).optional(),
		loginArgs: z.array(arg).max(20).optional(),
		capabilities: z
			.array(
				z.enum([
					"chat",
					"terminal",
					"models",
					"quota",
					"history",
					"resume",
					"fork",
					"steer",
					"tools",
					"images",
					"nativeChildren",
					"controls",
					"delegate",
				]),
			)
			.max(32),
		access: z
			.array(
				z.enum([
					"workspace",
					"workspaceWrite",
					"login",
					"usage",
					"managedTools",
					"process",
					"vendorNetwork",
					"delegation",
				]),
			)
			.max(16),
		engine: z.discriminatedUnion("kind", [
			z.strictObject({
				kind: z.literal("worker"),
				entry: z.literal("worker.mjs"),
			}),
			z.strictObject({
				kind: z.literal("acp"),
				args: z.array(arg).max(64),
				protocolVersion: z.union([z.literal(1), z.literal(2)]).optional(),
			}),
		]),
		models: z.array(choice).max(1000).optional(),
		efforts: z
			.array(
				choice.extend({
					models: z.array(choice.shape.id).max(1000).optional(),
				}),
			)
			.max(50)
			.optional(),
		startModes: z
			.object({
				modes: z.array(mode).min(1).max(64),
				defaultModeId: z.string().min(1),
			})
			.optional(),
		terminal: z
			.strictObject({
				args: z.array(arg),
				env: z
					.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), arg)
					.optional(),
				modelFlag: arg.optional(),
				modelEnv: z
					.string()
					.regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
					.max(128)
					.optional(),
				effortFlag: arg.nullable().optional(),
				effortValuePrefix: arg.optional(),
				modeFlag: arg.optional(),
				modes: z
					.array(
						z.strictObject({
							id: z.string().min(1).max(256),
							label,
							args: z.array(arg).max(64).optional(),
							value: arg.optional(),
						}),
					)
					.max(64)
					.optional(),
				modelVariants: z
					.record(z.string().max(256), z.record(z.string().max(256), arg))
					.optional(),
				requiresModel: z.boolean().optional(),
				resumeArgs: z.array(arg).optional(),
				forkArgs: z.array(arg).optional(),
				promptTransport: z.enum(["argv", "stdin"]).optional(),
				promptArgs: z.array(arg).optional(),
			})
			.optional(),
		icon: z.literal("icon.png").optional(),
	})
	.superRefine((p, ctx) => {
		if (!p.capabilities.includes("chat"))
			ctx.addIssue({ code: "custom", message: "Chat capability is required" });
		if (
			p.startModes &&
			!p.startModes.modes.some((m) => m.id === p.startModes?.defaultModeId)
		)
			ctx.addIssue({ code: "custom", message: "Unknown default mode" });
		if (p.capabilities.includes("tools") && !p.access.includes("managedTools"))
			ctx.addIssue({ code: "custom", message: "Tool access must be declared" });
		for (const m of p.startModes?.modes ?? []) {
			if (m.fullAccess && m.permissionLevel && m.permissionLevel !== "full")
				ctx.addIssue({
					code: "custom",
					message: `Mode ${m.id} is fullAccess, so its permissionLevel must be "full" or omitted`,
					path: ["startModes", "modes"],
				});
		}
		const dup = (ids: string[] | undefined, what: string) => {
			if (ids && new Set(ids).size !== ids.length)
				ctx.addIssue({ code: "custom", message: `Duplicate ${what} id` });
		};
		dup(
			p.models?.map((m) => m.id),
			"model",
		);
		dup(
			p.efforts?.map((m) => m.id),
			"effort",
		);
		dup(
			p.startModes?.modes.map((m) => m.id),
			"mode",
		);
		dup(p.capabilities, "capability");
		dup(p.access, "access");
		dup(
			p.terminal?.modes?.map((m) => m.id),
			"terminal mode",
		);
	});
export type ProviderManifest = z.infer<typeof providerManifestSchema>;
export type ProviderDescriptor = Pick<
	ProviderManifest,
	| "id"
	| "harness"
	| "label"
	| "version"
	| "description"
	| "publisher"
	| "capabilities"
	| "access"
	| "startModes"
	| "models"
	| "efforts"
	| "binary"
	| "minVersion"
> & {
	terminal?: {
		args?: readonly string[];
		env?: Readonly<Record<string, string>>;
		promptTransport?: "argv" | "stdin";
		promptArgs?: readonly string[];
		resumeArgs?: readonly string[];
		forkArgs?: readonly string[];
		modelFlag?: string;
		modelEnv?: string;
		effortFlag?: string | null;
		effortValuePrefix?: string;
		modeFlag?: string;
		modes?: readonly {
			id: string;
			label: string;
			args?: readonly string[];
			value?: string;
		}[];
		modelVariants?: Readonly<Record<string, Readonly<Record<string, string>>>>;
		requiresModel?: boolean;
	};
	source: "builtin" | "installed" | "catalog";
	state:
		| "ready"
		| "disabled"
		| "unavailable"
		| "available"
		| "incompatible"
		| "signed-out";
	digest: string;
	detail?: string;
	iconUrl?: string;
	signInCommand?: string;
};
export type ProviderSnapshot = {
	revision: string;
	providers: ProviderDescriptor[];
	canManage: boolean;
};
export type ProviderModel = {
	id: string;
	label: string;
	description?: string;
	efforts?: { id: string; label: string; model?: string }[];
	facets?: { role: string; value: string }[];
	supportsImages?: boolean;
};
export type ProviderCatalog = {
	models: ProviderModel[];
	defaultModel?: string;
	defaultEffort?: string;
	availability: "reported" | "unknown";
};
export type ProviderModelSurface = "chat" | "terminal";
