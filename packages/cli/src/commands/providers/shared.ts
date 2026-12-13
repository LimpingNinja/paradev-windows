import {
	type InstalledProvider,
	manageProvider,
	type ProviderManageAction,
	ProviderStoreError,
	readProviderStore,
} from "@superset/agent-setup";
import { boolean, CLIError, positional, string } from "@superset/cli-framework";
import { command } from "../../lib/command";

export function homeOption() {
	return string().desc(
		"App home directory that holds the provider store (default: this machine's app home)",
	);
}

export function homeOf(options: Record<string, unknown>): string | undefined {
	return (options.home as string | undefined) || undefined;
}

export async function runStore<T>(work: () => Promise<T> | T): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof ProviderStoreError) {
			throw new CLIError(error.message);
		}
		throw error;
	}
}

export function providerRow(
	provider: InstalledProvider,
	status: string,
): Record<string, unknown> {
	return {
		id: provider.manifest.id,
		label: provider.manifest.label,
		version: provider.manifest.version,
		publisher: provider.manifest.publisher,
		harness: provider.manifest.harness,
		status,
		digest: provider.digest,
		directory: provider.directory,
	};
}

export function installOptions() {
	return {
		trustLocal: boolean().desc(
			"Approve this unsigned local package on this machine. Provider code runs with your operating system rights",
		),
		install: boolean().desc(
			"Activate the staged version right away for new chats",
		),
		home: homeOption(),
	};
}

export async function stageAndMaybeInstall(
	staged: InstalledProvider,
	options: Record<string, unknown>,
): Promise<{ message: string }> {
	const home = homeOf(options);
	if (options.install) {
		await runStore(() =>
			manageProvider(
				{ id: staged.manifest.id, action: "install", digest: staged.digest },
				home,
			),
		);
		return {
			message: `Installed ${staged.manifest.id}@${staged.manifest.version} (${staged.digest}). New chats can use it; running chats keep their version.`,
		};
	}
	return {
		message: `Staged ${staged.manifest.id}@${staged.manifest.version} (${staged.digest}). It is not active yet. Run: paradev providers install ${staged.manifest.id} --digest ${staged.digest}`,
	};
}

export function expectedActiveOf(
	options: Record<string, unknown>,
): string | null | undefined {
	const expected = options.expectedActive as string | undefined;
	const expectedNone = Boolean(options.expectedNone);
	if (expected && expectedNone) {
		throw new CLIError(
			"Use only one of --expected-active and --expected-none.",
		);
	}
	if (expectedNone) return null;
	return expected || undefined;
}

export function activeDigest(id: string, home?: string): string {
	const active = readProviderStore(home).find((p) => p.manifest.id === id);
	if (!active) {
		throw new CLIError(
			`Provider "${id}" is not installed on this machine.`,
			"Run: paradev providers list --available",
		);
	}
	return active.digest;
}

export function manageCommand(
	action: ProviderManageAction,
	description: string,
	digest: "required" | "active" | "optional",
) {
	return command({
		description,
		skipMiddleware: true,
		args: [
			positional("id").required().desc("Provider id, such as example.studio"),
		],
		options: {
			digest: string().desc(
				digest === "required"
					? "Digest of the staged version to activate (from providers list --available)"
					: action === "rollback"
						? "Digest of the version to roll back to. Repeating it when that version is already active changes nothing. Without it, the previous version is used"
						: "Digest to act on (default: the active version)",
			),
			expectedActive: string().desc(
				"Digest you expect to be active now, from a list or consent screen. The change is refused if a different version is active",
			),
			expectedNone: boolean().desc(
				"Refuse the change if any version is already active, because you approved it against no active version",
			),
			home: homeOption(),
		},
		run: async ({ args, options }) => {
			const id = args.id as string;
			const home = homeOf(options);
			let target = (options.digest as string | undefined) ?? "";
			if (digest === "required" && !target) {
				throw new CLIError(
					`--digest is required, so the version you reviewed is the version that runs.`,
					"Run: paradev providers list --available",
				);
			}
			if (digest === "active" && !target) {
				target = await runStore(() => activeDigest(id, home));
			}
			const expectedActiveDigest = expectedActiveOf(options);
			await runStore(() =>
				manageProvider(
					{ id, action, digest: target, expectedActiveDigest },
					home,
				),
			);
			const now = readProviderStore(home).find((p) => p.manifest.id === id);
			return {
				data: {
					id,
					action,
					digest: now?.digest ?? target,
					enabled: now?.enabled ?? false,
					installed: Boolean(now),
				},
				message: manageMessage(action, id, now),
			};
		},
	});
}

function manageMessage(
	action: ProviderManageAction,
	id: string,
	now: InstalledProvider | undefined,
): string {
	switch (action) {
		case "install":
			return `Installed ${id}@${now?.manifest.version ?? ""}. New chats can use it.`;
		case "update":
			return `Updated ${id} to ${now?.manifest.version ?? ""}. Running chats keep their version.`;
		case "rollback":
			return `Rolled ${id} back to ${now?.manifest.version ?? ""}. Running chats keep their version.`;
		case "disable":
			return `${id} disabled. Running chats are not stopped.`;
		case "enable":
			return `${id} enabled.`;
		case "remove":
			return now
				? `Removed that version of ${id}.`
				: `Removed ${id}. Chats and transcripts stay, but they need the provider to continue. Versions held by running chats are kept until they end.`;
	}
}
