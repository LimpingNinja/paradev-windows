import { eq } from "drizzle-orm";
import { projects, workspaces } from "../../../../db/schema";
import {
	chainPhases,
	invalidConfigCommand,
	loadProjectConfig,
} from "../../../../runtime/setup/config";
import { trackConfigResolved } from "../../../../runtime/setup/track-config-resolved";
import { isRemoteUser } from "../../../../terminal/remote-user";
import { createTerminalSessionInternal } from "../../../../terminal/terminal";
import {
	getTerminalBaseEnv,
	resolveLaunchShell,
	waitForTerminalBaseEnv,
} from "../../../../terminal/env";
import type { HostServiceContext } from "../../../../types";
import type { TerminalDescriptor } from "./types";

interface StartSetupTerminalArgs {
	ctx: HostServiceContext;
	workspaceId: string;
	/**
	 * Appended to the resolved setup command so it runs in the
	 * setup terminal only after setup succeeds. Ignored when no setup command
	 * resolves — the caller must then dispatch it separately.
	 */
	chainCommand?: string;
}

interface StartSetupTerminalResult {
	terminal: TerminalDescriptor | null;
	warning: string | null;
	/** True when `chainCommand` was chained into the started setup terminal. */
	chained: boolean;
}

/**
 * Resolve and start the workspace-creation setup terminal, if any.
 *
 * Runs `[install]` then `[setup]` from {@link loadProjectConfig}. Failures
 * short-circuit in the terminal's shell. Scripts that need the canonical
 * config dir read `$SUPERSET_ROOT_PATH`, injected by the v2 terminal
 * env builder. Configured `cwd` is honored via the terminal session.
 *
 * No-op when no source resolves to anything runnable.
 */
export async function startSetupTerminalIfPresent(
	args: StartSetupTerminalArgs,
): Promise<StartSetupTerminalResult> {
	const row = args.ctx.db
		.select({
			worktreePath: workspaces.worktreePath,
			repoPath: projects.repoPath,
			// The inner join guarantees a project row; select its id rather
			// than the (nullable) workspace column.
			projectId: projects.id,
		})
		.from(workspaces)
		.innerJoin(projects, eq(projects.id, workspaces.projectId))
		.where(eq(workspaces.id, args.workspaceId))
		.get();

	if (!row || !row.worktreePath || !row.repoPath) {
		return { terminal: null, warning: null, chained: false };
	}

	const configArgs = {
		repoPath: row.repoPath,
		projectId: row.projectId,
		worktreePath: row.worktreePath,
	};
	const config = loadProjectConfig(configArgs);
	trackConfigResolved({
		api: args.ctx.api,
		organizationId: args.ctx.organizationId,
		workspaceId: args.workspaceId,
		phase: "setup",
		repoPath: row.repoPath,
		projectId: row.projectId,
		worktreePath: row.worktreePath,
	});
	if (!config) return { terminal: null, warning: null, chained: false };

	await waitForTerminalBaseEnv();
	const resolved = resolveInitialCommand(
		{
			...configArgs,
			shell: resolveLaunchShell(getTerminalBaseEnv()),
			chainCommand: args.chainCommand,
		},
		config,
	);
	if (!resolved) {
		return { terminal: null, warning: null, chained: false };
	}
	const initialCommand = resolved.initialCommand;

	const terminalId = crypto.randomUUID();
	const result = await createTerminalSessionInternal({
		terminalId,
		workspaceId: args.workspaceId,
		db: args.ctx.db,
		eventBus: args.ctx.eventBus,
		createdByRemoteUser: isRemoteUser(args.ctx.isLocalCaller),
		initialCommand,
		...(resolved.cwd && { cwd: resolved.cwd }),
	});
	if ("error" in result) {
		return {
			terminal: null,
			warning: `Failed to start setup terminal: ${result.error}`,
			chained: false,
		};
	}

	return {
		terminal: {
			id: terminalId,
			role: "setup",
			label: "Workspace Setup",
		},
		warning: null,
		chained: Boolean(args.chainCommand),
	};
}

/** Exported for tests. Resolves the initial command for the setup terminal. */
export function resolveInitialCommand(
	args: {
		repoPath: string;
		projectId: string;
		worktreePath?: string;
		appHomeDir?: string;
		shell?: string;
		chainCommand?: string;
	},
	config = loadProjectConfig(args),
): { initialCommand: string; cwd?: string } | null {
	if (!config) return null;
	if (config.kind === "invalid") {
		return { initialCommand: invalidConfigCommand(config) };
	}
	const setup = chainPhases(
		[config.resolved.install, config.resolved.setup],
		args.worktreePath ?? args.repoPath,
		{ shell: args.shell, after: args.chainCommand },
	);
	if (!setup) return null;
	return {
		initialCommand: setup.command,
		...(setup.cwd && { cwd: setup.cwd }),
	};
}
