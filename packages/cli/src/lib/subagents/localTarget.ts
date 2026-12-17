import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveAppHomeDir } from "@superset/agent-setup/paths";
import { CLIError } from "@superset/cli-framework";
import { getHostId } from "@superset/shared/host-info";
import type { CliContext } from "../command";
import {
	type HostServiceManifest,
	isProcessAlive,
	readManifest,
} from "../host/manifest";
import { type ResolvedHostTarget, resolveHostTarget } from "../host-target";
import { createCliToolContext } from "../tool-context";
import { backendFromHostClient, type SubagentBackend } from "./client";

export function listLiveLocalManifests(): HostServiceManifest[] {
	const hostDir = join(resolveAppHomeDir(), "host");
	if (!existsSync(hostDir)) return [];
	const manifests: HostServiceManifest[] = [];
	for (const entry of readdirSync(hostDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const manifest = readManifest(entry.name);
		if (manifest && isProcessAlive(manifest.pid)) manifests.push(manifest);
	}
	return manifests;
}

export interface LocalServeTarget {
	organizationId: string;
	target: ResolvedHostTarget;
}

export async function resolveLocalWorkspaceTarget(input: {
	organizationId?: string;
	userJwt: string;
	api: CliContext["api"];
	workspaceId: string;
}): Promise<LocalServeTarget> {
	const candidates = [
		...new Set(
			[
				input.organizationId,
				...listLiveLocalManifests().map((manifest) => manifest.organizationId),
			].filter((value): value is string => Boolean(value?.trim())),
		),
	];
	if (candidates.length === 0) {
		throw new CLIError(
			"Host service for this machine isn't running",
			"Run: paradev start",
		);
	}
	for (const organizationId of candidates) {
		try {
			const target = await resolveHostTarget({
				requestedHostId: getHostId(),
				organizationId,
				userJwt: input.userJwt,
				api: input.api,
			});
			const workspaces = await target.client.workspace.list.query();
			if (workspaces.some((row) => row.id === input.workspaceId)) {
				return { organizationId, target };
			}
		} catch {
			// A stale or foreign manifest must not hide a live local host.
		}
	}
	throw new CLIError(
		`Workspace not found on this host: ${input.workspaceId}`,
		"Pass --host <id> if it lives on another machine",
	);
}

export async function resolveServeBackend(
	ctx: CliContext,
	flags: { host?: string; local?: boolean },
	workspaceId: string,
): Promise<SubagentBackend> {
	if (!flags.local && flags.host) {
		const tools = createCliToolContext(ctx, {
			host: flags.host,
			local: undefined,
		});
		const { target } = await tools.workspaceTarget(workspaceId);
		return backendFromHostClient(target.client);
	}
	if (flags.local) {
		const { target } = await resolveLocalWorkspaceTarget({
			organizationId: ctx.config.organizationId,
			userJwt: ctx.bearer,
			api: ctx.api,
			workspaceId,
		});
		return backendFromHostClient(target.client);
	}
	try {
		const { target } = await resolveLocalWorkspaceTarget({
			organizationId: ctx.config.organizationId,
			userJwt: ctx.bearer,
			api: ctx.api,
			workspaceId,
		});
		return backendFromHostClient(target.client);
	} catch {
		const tools = createCliToolContext(ctx, {
			host: undefined,
			local: undefined,
		});
		const { target } = await tools.workspaceTarget(workspaceId);
		return backendFromHostClient(target.client);
	}
}
