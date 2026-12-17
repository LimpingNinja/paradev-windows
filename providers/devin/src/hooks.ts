import { z } from "zod";
import type {
	AcpChildEvent,
	AcpHooks,
} from "../../../packages/chat-runtime/src/harness/acp/hooks";
import { fusionFacets, isFusionModelId } from "./fusion";

/**
 * Devin's `cognition.ai/*` ACP extensions, expressed through the shared
 * adapter's vendor-neutral hooks. This file is the only place the vendor
 * keys are named; the host ACP engine stays free of them.
 */

const updateMetaSchema = z.object({
	"cognition.ai/subagent_started": z
		.object({
			agentId: z.string().min(1),
			title: z.string().optional(),
			task: z.string().optional(),
		})
		.optional(),
	"cognition.ai/subagent_completed": z
		.object({
			agentId: z.string().min(1),
			success: z.boolean(),
			summary: z.string().optional(),
		})
		.optional(),
	"cognition.ai/subagent_context": z
		.object({ parentAgentId: z.string() })
		.optional(),
});

const midTurnMetaSchema = z.object({
	"cognition.ai/midTurnPrompts": z.literal(true),
});

const supportsImagesMetaSchema = z.looseObject({
	"cognition.ai/supportsImages": z.boolean().optional(),
});

function childId(agentId: string): string {
	return `devin:${agentId}`;
}

export function devinChildEvent(
	update: Record<string, unknown>,
): AcpChildEvent | undefined {
	const meta = updateMetaSchema.safeParse(update._meta).data;
	if (!meta) return undefined;
	const parent = meta["cognition.ai/subagent_context"]?.parentAgentId;
	const parentChildId =
		parent && parent !== "root" ? childId(parent) : undefined;
	const start = meta["cognition.ai/subagent_started"];
	if (start) {
		return {
			kind: "started",
			childId: childId(start.agentId),
			...(start.title ? { title: start.title } : {}),
			...(start.task ? { task: start.task } : {}),
			...(parentChildId ? { parentChildId } : {}),
		};
	}
	const end = meta["cognition.ai/subagent_completed"];
	if (end) {
		return {
			kind: "completed",
			childId: childId(end.agentId),
			success: end.success,
			...(end.summary ? { summary: end.summary } : {}),
		};
	}
	if (!parentChildId) return undefined;
	return { kind: "activity", childId: parentChildId };
}

function metaRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

export const devinHooks: AcpHooks = {
	strictSelections: { requiresEffort: isFusionModelId },
	modelFacets: ({ value, name }) =>
		fusionFacets(value, name.replace(/\s+/g, " ").trim()),
	midTurnPrompts: (agentCapabilities) =>
		midTurnMetaSchema.safeParse(agentCapabilities._meta).success,
	childEvent: devinChildEvent,
	modelSupportsImages: (option) =>
		supportsImagesMetaSchema.safeParse(option._meta).data?.[
			"cognition.ai/supportsImages"
		],
	approvalTitle: (toolCall) => {
		const meta = metaRecord(metaRecord(toolCall)?._meta);
		const command = meta?.["cognition.ai/editableCommand"];
		return typeof command === "string" && command ? command : undefined;
	},
	toolName: (update) => {
		const meta = metaRecord(metaRecord(update)?._meta);
		const name = meta?.["cognition.ai/inferenceToolName"];
		return typeof name === "string" && name ? name : undefined;
	},
	exactStartOption: (id) => id.includes("-sidekick-"),
};
