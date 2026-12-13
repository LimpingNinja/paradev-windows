import { execFile } from "node:child_process";
import { mkdtemp, rmdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import type {
	ProviderCatalog,
	ProviderModel,
} from "../../../packages/shared/src/chat-providers";

export const MUSE_MODEL_FLAG = "--model";
export const MUSE_EFFORT_FLAG = "--reasoning-effort";

export interface MuseFallbackModel {
	id: string;
	label: string;
	efforts: string[];
}

const MAX_EFFORT_MODELS: ReadonlySet<string> = new Set([
	"muse-wonder-1.0",
	"muse-wonder-full-1.0",
	"muse-ember-1.1",
	"muse-ember-1.0",
	"muse-spark-1.3",
]);

export const MUSE_EFFORTS: readonly { id: string; label: string }[] = [
	{ id: "minimal", label: "Minimal" },
	{ id: "low", label: "Low" },
	{ id: "medium", label: "Medium" },
	{ id: "high", label: "High" },
	{ id: "xhigh", label: "xHigh" },
	{ id: "max", label: "Max" },
];

/** Effort ids a model accepts; `max` is gated to the models that take it. Unknown live models keep every effort except `max`. */
export function museEffortsForModel(modelId: string): string[] {
	return MUSE_EFFORTS.map((effort) => effort.id).filter(
		(id) => id !== "max" || MAX_EFFORT_MODELS.has(modelId),
	);
}

function fallback(id: string, label: string): MuseFallbackModel {
	return { id, label, efforts: museEffortsForModel(id) };
}

/** Bundled choices shown when live discovery fails or returns nothing; a chat is never locked to an empty list. */
export const MUSE_FALLBACK_MODELS: readonly MuseFallbackModel[] = [
	fallback("muse-wonder-1.0", "Muse Wonder 1.0"),
	fallback("muse-wonder-full-1.0", "Muse Wonder Full 1.0"),
	fallback("muse-ember-1.1", "Muse Ember 1.1"),
	fallback("muse-ember-1.0", "Muse Ember 1.0"),
	fallback("muse-spark-1.3", "Muse Spark 1.3"),
	fallback("muse-spark-1.2", "Muse Spark 1.2"),
];

export function museModelLabel(id: string): string {
	return MUSE_FALLBACK_MODELS.find((model) => model.id === id)?.label ?? id;
}

function toProviderModel(id: string): ProviderModel {
	return {
		id,
		label: museModelLabel(id),
		efforts: museEffortsForModel(id).map((effortId) => ({
			id: effortId,
			label:
				MUSE_EFFORTS.find((effort) => effort.id === effortId)?.label ??
				effortId,
		})),
		supportsImages: true,
	};
}

export type ExecFileRunner = (
	command: string,
	args: string[],
	options: {
		env?: NodeJS.ProcessEnv;
		cwd: string;
		timeout: number;
		windowsHide: boolean;
		maxBuffer: number;
	},
) => Promise<{ stdout: string }>;

const runFile = promisify(execFile);
const defaultRunner: ExecFileRunner = async (command, args, options) => {
	const { stdout } = await runFile(command, args, options);
	return { stdout: stdout.toString() };
};

/** Live model ids from `muse exec --list-models`, as the embedded host launch read them. */
export async function listMuseModelIds(
	cwd: string,
	cli: { command: string; env?: NodeJS.ProcessEnv },
	runner: ExecFileRunner = defaultRunner,
): Promise<string[]> {
	// Muse rejects a workspace containing its temporary output directory, including the Windows home directory.
	const scratch =
		relative(homedir(), cwd) === ""
			? await mkdtemp(join(tmpdir(), "paradev-muse-models-"))
			: undefined;
	try {
		const { stdout } = await runner(cli.command, ["exec", "--list-models"], {
			env: cli.env,
			cwd: scratch ?? cwd,
			timeout: 6000,
			windowsHide: true,
			maxBuffer: 128 * 1024,
		});
		return [
			...new Set(
				stdout
					.split(/\r?\n/)
					.map((id) => id.trim())
					.filter((id) => /^[\w][\w./:+-]*$/.test(id)),
			),
		];
	} finally {
		if (scratch) await rmdir(scratch).catch(() => undefined);
	}
}

/**
 * Session-free catalog for the picker. A reported live list wins; a failed
 * request and a successful empty result both fall back to the bundled
 * choices, marked `unknown` so the host retries on reopen.
 */
export async function museCatalog(options: {
	command: string;
	env?: NodeJS.ProcessEnv;
	cwd: string;
	listModelIds?: (cwd: string) => Promise<string[]>;
}): Promise<ProviderCatalog> {
	try {
		const ids = options.listModelIds
			? await options.listModelIds(options.cwd)
			: await listMuseModelIds(options.cwd, {
					command: options.command,
					env: options.env,
				});
		if (ids.length > 0) {
			return { models: ids.map(toProviderModel), availability: "reported" };
		}
	} catch {
		// Bundled fallback below.
	}
	return {
		models: MUSE_FALLBACK_MODELS.map((model) => toProviderModel(model.id)),
		availability: "unknown",
	};
}
