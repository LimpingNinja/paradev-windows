import { execFile } from "node:child_process";
import { mkdtemp, rmdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { MUSE_HARNESS_ID, MUSE_PRESET_ID } from "@superset/chat/core";
import {
	type HarnessFactory,
	MuseAdapter,
	type ResolveAttachment,
} from "@superset/chat-runtime";
import {
	getAgentEfforts,
	getAgentModelSupport,
} from "@superset/shared/agent-models";
import type { HostDb } from "../db";
import { cliFloor } from "./acpCatalogue";
import { resolveAgentCli } from "./agentCli";
import { buildChatAgentEnv } from "./agentEnv";
import { pluginMcpServers } from "./pluginMcpServers";

const run = promisify(execFile);
async function listMuseModelIds(
	cwd: string,
	cli: Awaited<ReturnType<typeof resolveAgentCli>>,
) {
	// Muse rejects a workspace containing its temporary output directory, including the Windows home directory.
	const scratch =
		relative(homedir(), cwd) === ""
			? await mkdtemp(join(tmpdir(), "paradev-muse-models-"))
			: undefined;
	try {
		const { stdout } = await run(cli.command, ["exec", "--list-models"], {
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

export function nativeHarnesses(
	db: HostDb,
	resolveAttachment: ResolveAttachment,
) {
	return new Map<string, HarnessFactory>([
		[
			MUSE_HARNESS_ID,
			(options) => {
				const launch = () =>
					resolveAgentCli({
						binary: MUSE_PRESET_ID,
						...cliFloor(MUSE_HARNESS_ID),
						env: () =>
							buildChatAgentEnv({
								db,
								cwd: options.cwd,
								workspaceId: options.scopeId,
								terminalId: options.terminalId,
								agentConfigId: options.agentConfigId,
								presetId: MUSE_PRESET_ID,
							}),
					});
				return new MuseAdapter({
					fallbackModels: getAgentModelSupport(MUSE_PRESET_ID)?.models.map(
						(model) => ({
							...model,
							efforts: getAgentEfforts(MUSE_PRESET_ID, model.id).map(
								(e) => e.id,
							),
						}),
					),
					resolveAttachment,
					pluginMcpServers,
					launch,
					listModelIds: async (cwd) => listMuseModelIds(cwd, await launch()),
				});
			},
		],
	]);
}
