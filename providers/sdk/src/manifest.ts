export type PermissionLevel = "read-only" | "ask" | "auto" | "full";

export type ProviderChoice = { id: string; label: string };

export type ProviderMode = ProviderChoice & {
	fullAccess?: true;
	permissionLevel?: PermissionLevel;
};

export type ProviderManifest = {
	format: 1;
	api: 1;
	id: string;
	harness: string;
	version: string;
	label: string;
	description: string;
	publisher: string;
	binary: string;
	minVersion?: string;
	loginArgs?: string[];
	capabilities: string[];
	access: string[];
	engine:
		| { kind: "worker"; entry: "worker.mjs" }
		| { kind: "acp"; args: string[]; protocolVersion?: 1 | 2 };
	models?: ProviderChoice[];
	efforts?: (ProviderChoice & { models?: string[] })[];
	startModes?: { modes: ProviderMode[]; defaultModeId: string };
	terminal?: {
		args: string[];
		env?: Record<string, string>;
		modelFlag?: string;
		modelEnv?: string;
		effortFlag?: string | null;
		effortValuePrefix?: string;
		modeFlag?: string;
		modes?: { id: string; label: string; args?: string[]; value?: string }[];
		modelVariants?: Record<string, Record<string, string>>;
		requiresModel?: boolean;
		resumeArgs?: string[];
		forkArgs?: string[];
		promptTransport?: "argv" | "stdin";
		promptArgs?: string[];
	};
	icon?: "icon.png";
};

export type ManifestIssue = { path: string; message: string };

export type ManifestValidation =
	| { ok: true; manifest: ProviderManifest }
	| { ok: false; issues: ManifestIssue[] };

const NAME_RE = /^[a-z][a-z0-9-]{0,47}(?:\.[a-z0-9-]+)*$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BINARY_RE = /^[\w][\w.-]{0,100}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CAPABILITIES = new Set([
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
]);
const ACCESS = new Set([
	"workspace",
	"workspaceWrite",
	"login",
	"usage",
	"managedTools",
	"process",
	"vendorNetwork",
	"delegation",
]);
const PERMISSION_LEVELS = new Set(["read-only", "ask", "auto", "full"]);
const TOP_LEVEL_KEYS = new Set([
	"format",
	"api",
	"id",
	"harness",
	"version",
	"label",
	"description",
	"publisher",
	"binary",
	"minVersion",
	"loginArgs",
	"capabilities",
	"access",
	"engine",
	"models",
	"efforts",
	"startModes",
	"terminal",
	"icon",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateProviderManifest(value: unknown): ManifestValidation {
	const issues: ManifestIssue[] = [];
	const add = (path: string, message: string): void => {
		issues.push({ path, message });
	};
	if (!isRecord(value)) {
		return {
			ok: false,
			issues: [{ path: "", message: "manifest must be an object" }],
		};
	}
	for (const key of Object.keys(value)) {
		if (!TOP_LEVEL_KEYS.has(key)) add(key, "unknown field");
	}
	const name = (field: string): void => {
		const fieldValue = value[field];
		if (
			typeof fieldValue !== "string" ||
			!NAME_RE.test(fieldValue) ||
			fieldValue.length > 80
		) {
			add(field, "must be a lowercase provider name");
		}
	};
	const label = (fieldValue: unknown, path: string): void => {
		if (
			typeof fieldValue !== "string" ||
			fieldValue.trim().length === 0 ||
			fieldValue.length > 160
		) {
			add(path, "must be a non-empty label under 160 characters");
		}
	};
	const arg = (fieldValue: unknown, path: string): void => {
		if (
			typeof fieldValue !== "string" ||
			fieldValue.length > 1024 ||
			fieldValue.includes("\0")
		) {
			add(path, "must be an argument string under 1024 characters without NUL");
		}
	};
	const args = (fieldValue: unknown, path: string, max: number): void => {
		if (!Array.isArray(fieldValue) || fieldValue.length > max) {
			add(path, `must be an array of at most ${max} arguments`);
			return;
		}
		fieldValue.forEach((entry, index) => {
			arg(entry, `${path}.${index}`);
		});
	};
	const choice = (fieldValue: unknown, path: string): void => {
		if (!isRecord(fieldValue)) {
			add(path, "must be an object with id and label");
			return;
		}
		if (
			typeof fieldValue.id !== "string" ||
			fieldValue.id.length === 0 ||
			fieldValue.id.length > 256
		) {
			add(`${path}.id`, "must be a non-empty id under 256 characters");
		}
		label(fieldValue.label, `${path}.label`);
	};
	const choices = (fieldValue: unknown, path: string, max: number): void => {
		if (!Array.isArray(fieldValue) || fieldValue.length > max) {
			add(path, `must be an array of at most ${max} choices`);
			return;
		}
		fieldValue.forEach((entry, index) => {
			choice(entry, `${path}.${index}`);
		});
	};

	if (value.format !== 1) add("format", "must be 1");
	if (value.api !== 1) add("api", "must be 1");
	name("id");
	name("harness");
	name("publisher");
	if (
		typeof value.version !== "string" ||
		!VERSION_RE.test(value.version) ||
		value.version.length > 32
	) {
		add("version", "must be a three-part version such as 1.0.0");
	}
	label(value.label, "label");
	if (
		typeof value.description !== "string" ||
		value.description.length > 1000
	) {
		add("description", "must be a string under 1000 characters");
	}
	if (typeof value.binary !== "string" || !BINARY_RE.test(value.binary)) {
		add("binary", "must be a plain executable name");
	}
	if (
		value.minVersion !== undefined &&
		(typeof value.minVersion !== "string" || value.minVersion.length > 40)
	) {
		add("minVersion", "must be a string under 40 characters");
	}
	if (value.loginArgs !== undefined) args(value.loginArgs, "loginArgs", 20);

	const enumList = (
		fieldValue: unknown,
		path: string,
		allowed: Set<string>,
		max: number,
	): string[] => {
		if (!Array.isArray(fieldValue) || fieldValue.length > max) {
			add(path, `must be an array of at most ${max} values`);
			return [];
		}
		for (const entry of fieldValue) {
			if (typeof entry !== "string" || !allowed.has(entry)) {
				add(path, `has an unsupported value ${JSON.stringify(entry)}`);
			}
		}
		return fieldValue.filter(
			(entry): entry is string => typeof entry === "string",
		);
	};
	const capabilities = enumList(
		value.capabilities,
		"capabilities",
		CAPABILITIES,
		32,
	);
	const access = enumList(value.access, "access", ACCESS, 16);

	if (!isRecord(value.engine)) {
		add("engine", "must be an object");
	} else if (value.engine.kind === "worker") {
		if (value.engine.entry !== "worker.mjs")
			add("engine.entry", 'must be "worker.mjs"');
	} else if (value.engine.kind === "acp") {
		args(value.engine.args, "engine.args", 64);
		if (
			value.engine.protocolVersion !== undefined &&
			value.engine.protocolVersion !== 1 &&
			value.engine.protocolVersion !== 2
		) {
			add("engine.protocolVersion", "must be 1 or 2");
		}
	} else {
		add("engine.kind", 'must be "worker" or "acp"');
	}

	if (value.models !== undefined) choices(value.models, "models", 1000);
	if (value.efforts !== undefined) {
		if (!Array.isArray(value.efforts) || value.efforts.length > 50) {
			add("efforts", "must be an array of at most 50 choices");
		} else {
			value.efforts.forEach((entry, index) => {
				choice(entry, `efforts.${index}`);
			});
		}
	}

	let modes: ProviderMode[] = [];
	if (value.startModes !== undefined) {
		if (!isRecord(value.startModes) || !Array.isArray(value.startModes.modes)) {
			add("startModes", "must hold a modes array and a defaultModeId");
		} else {
			if (
				value.startModes.modes.length === 0 ||
				value.startModes.modes.length > 64
			) {
				add("startModes.modes", "must hold between 1 and 64 modes");
			}
			modes = value.startModes.modes as ProviderMode[];
			modes.forEach((mode, index) => {
				choice(mode, `startModes.modes.${index}`);
				if (!isRecord(mode)) return;
				if (mode.fullAccess !== undefined && mode.fullAccess !== true) {
					add(
						`startModes.modes.${index}.fullAccess`,
						"must be true when present",
					);
				}
				if (
					mode.permissionLevel !== undefined &&
					(typeof mode.permissionLevel !== "string" ||
						!PERMISSION_LEVELS.has(mode.permissionLevel))
				) {
					add(
						`startModes.modes.${index}.permissionLevel`,
						"must be read-only, ask, auto or full",
					);
				}
			});
			if (
				typeof value.startModes.defaultModeId !== "string" ||
				value.startModes.defaultModeId.length === 0
			) {
				add("startModes.defaultModeId", "must be a non-empty mode id");
			}
		}
	}

	if (value.terminal !== undefined) {
		if (!isRecord(value.terminal)) {
			add("terminal", "must be an object");
		} else {
			args(value.terminal.args, "terminal.args", 4096);
			if (value.terminal.env !== undefined) {
				if (!isRecord(value.terminal.env)) {
					add("terminal.env", "must be an object of argument strings");
				} else {
					for (const [key, entry] of Object.entries(value.terminal.env)) {
						if (!ENV_NAME_RE.test(key))
							add("terminal.env", `has an invalid variable name ${key}`);
						arg(entry, `terminal.env.${key}`);
					}
				}
			}
			if (
				value.terminal.promptTransport !== undefined &&
				value.terminal.promptTransport !== "argv" &&
				value.terminal.promptTransport !== "stdin"
			) {
				add("terminal.promptTransport", 'must be "argv" or "stdin"');
			}
		}
	}
	if (value.icon !== undefined && value.icon !== "icon.png") {
		add("icon", 'must be "icon.png"');
	}

	if (!capabilities.includes("chat"))
		add("capabilities", "Chat capability is required");
	if (isRecord(value.startModes) && Array.isArray(value.startModes.modes)) {
		const defaultModeId = (value.startModes as { defaultModeId?: unknown })
			.defaultModeId;
		if (!modes.some((mode) => isRecord(mode) && mode.id === defaultModeId)) {
			add("startModes", "Unknown default mode");
		}
		for (const mode of modes) {
			if (
				isRecord(mode) &&
				mode.fullAccess &&
				mode.permissionLevel &&
				mode.permissionLevel !== "full"
			) {
				add(
					"startModes.modes",
					`Mode ${String(mode.id)} is fullAccess, so its permissionLevel must be "full" or omitted`,
				);
			}
		}
	}
	if (capabilities.includes("tools") && !access.includes("managedTools")) {
		add("access", "Tool access must be declared");
	}
	const dup = (
		ids: (string | undefined)[],
		what: string,
		path: string,
	): void => {
		const defined = ids.filter((id): id is string => typeof id === "string");
		if (new Set(defined).size !== defined.length)
			add(path, `Duplicate ${what} id`);
	};
	dup(
		Array.isArray(value.models)
			? value.models.map((m) => (isRecord(m) ? (m.id as string) : undefined))
			: [],
		"model",
		"models",
	);
	dup(
		Array.isArray(value.efforts)
			? value.efforts.map((m) => (isRecord(m) ? (m.id as string) : undefined))
			: [],
		"effort",
		"efforts",
	);
	dup(
		modes.map((m) => (isRecord(m) ? (m.id as string) : undefined)),
		"mode",
		"startModes.modes",
	);
	dup(capabilities, "capability", "capabilities");
	dup(access, "access", "access");

	if (issues.length) return { ok: false, issues };
	return { ok: true, manifest: value as unknown as ProviderManifest };
}

export function parseProviderManifest(value: unknown): ProviderManifest {
	const result = validateProviderManifest(value);
	if (!result.ok) {
		throw new Error(
			`invalid provider manifest:\n- ${result.issues.map((issue) => `${issue.path || "manifest"}: ${issue.message}`).join("\n- ")}`,
		);
	}
	return result.manifest;
}
