import { selectionCategoryOf } from "../../../packages/chat/src/core/config/sessionSelections";
import {
	type AcpAdapterOptions,
	createAcpAdapter,
} from "../../../packages/chat-runtime/src/harness/acp";
import type {
	ChatMcpServer,
	HarnessAdapter,
	ResolveAttachment,
} from "../../../packages/chat-runtime/src/harness/types";
import { devinHooks } from "./hooks";
import type { DevinAcpCatalog, DevinModel } from "./models";
import {
	DEVIN_ACP_ARGS,
	DEVIN_PROTOCOL_VERSION,
	DEVIN_START_MODES,
} from "./modes";

export type DevinAdapterContext = {
	command: string;
	env: NodeJS.ProcessEnv;
	cwd: string;
	resolveAttachment: ResolveAttachment;
	pluginMcpServers: () => ChatMcpServer[];
};

/**
 * Extended ACP: the worker owns the ACP connection through the shared
 * adapter, with Devin behavior supplied as hooks. One dedicated
 * `devin acp --process-model in-process` per chat, ACP v1 (3000.15 serves
 * v1 directly and declines v2), so closing a chat leaves the shared daemon
 * and terminal sessions alone.
 */
export function createDevinAdapter(
	ctx: DevinAdapterContext,
	overrides: Partial<AcpAdapterOptions> = {},
): HarnessAdapter {
	return createAcpAdapter({
		command: ctx.command,
		args: [...DEVIN_ACP_ARGS],
		env: ctx.env,
		cwd: ctx.cwd,
		protocolVersion: DEVIN_PROTOCOL_VERSION,
		defaultModeId: DEVIN_START_MODES.defaultModeId,
		resolveAttachment: ctx.resolveAttachment,
		pluginMcpServers: ctx.pluginMcpServers,
		hooks: devinHooks,
		...overrides,
	});
}

/**
 * ACP model discovery for the catalog. The shared adapter speaks
 * `session/new` with no MCP servers and no prompt, and deletes the
 * discovery session where the agent offers delete.
 */
export async function discoverDevinAcpCatalog(
	ctx: DevinAdapterContext,
	overrides: Partial<AcpAdapterOptions> = {},
): Promise<DevinAcpCatalog | undefined> {
	const adapter = createDevinAdapter(
		{ ...ctx, pluginMcpServers: () => [] },
		overrides,
	);
	try {
		if (!adapter.discoverModels) return undefined;
		const options = await adapter.discoverModels(ctx.cwd);
		const modelOption = options.find(
			(option) => selectionCategoryOf(option) === "model",
		);
		if (!modelOption?.options.length) return { models: [] };
		const effortOption = options.find(
			(option) => selectionCategoryOf(option) === "thought_level",
		);
		return {
			models: modelOption.options.map((option) => {
				const extra = option as DevinModel;
				return {
					id: option.id,
					label: option.label,
					...(extra.facets ? { facets: extra.facets } : {}),
					...(option.description ? { description: option.description } : {}),
					...(typeof extra.supportsImages === "boolean"
						? { supportsImages: extra.supportsImages }
						: {}),
				};
			}),
			...(modelOption.currentValue
				? { defaultModel: modelOption.currentValue }
				: {}),
			...(effortOption?.currentValue
				? { defaultEffort: effortOption.currentValue }
				: {}),
			...(effortOption?.options.length
				? {
						defaultEfforts: effortOption.options.map((option) => ({
							id: option.id,
							label: option.label,
						})),
					}
				: {}),
		};
	} finally {
		await adapter.dispose().catch(() => undefined);
	}
}
