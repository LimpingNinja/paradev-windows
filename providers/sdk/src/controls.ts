import type {
	AdapterEvent,
	AvailableCommand,
	BackgroundTask,
	Item,
	SessionConfigOption,
	SessionPatch,
	Turn,
} from "./types";

export function selectOption(input: {
	id: string;
	label: string;
	category?: string;
	currentValue?: string;
	options: { id: string; label: string; description?: string }[];
}): SessionConfigOption {
	return {
		id: input.id,
		label: input.label,
		...(input.category ? { category: input.category } : {}),
		...(input.currentValue ? { currentValue: input.currentValue } : {}),
		options: input.options,
	};
}

export function command(input: {
	name: string;
	description?: string;
	hint?: string;
	category?: "native" | "mcp";
}): AvailableCommand {
	return {
		name: input.name,
		...(input.description ? { description: input.description } : {}),
		...(input.hint ? { hint: input.hint } : {}),
		...(input.category ? { category: input.category } : {}),
	};
}

export function sessionEvent(session: SessionPatch): AdapterEvent {
	return { kind: "session", session };
}

export function itemEvent(turnId: string, item: Item): AdapterEvent {
	return { kind: "item", item, turnId };
}

export function turnEvent(turn: Turn): AdapterEvent {
	return { kind: "turn", turn };
}

export function textDelta(itemId: string, append: string): AdapterEvent {
	return { kind: "delta", delta: { type: "text", itemId, append } };
}

export function agentMessage(input: {
	id: string;
	turnId: string;
	text: string;
	startedAtMs: number;
	model?: string;
}): AdapterEvent {
	return itemEvent(input.turnId, {
		kind: "agent_message",
		id: input.id,
		startedAtMs: input.startedAtMs,
		text: input.text,
		...(input.model ? { model: input.model } : {}),
	});
}

export function backgroundTask(input: {
	id: string;
	name: string;
	detail?: string;
	canStop?: boolean;
	canSteer?: boolean;
	canBackground?: boolean;
	status?: "running" | "idle" | "stopped" | "failed";
	startedAtMs: number;
}): BackgroundTask {
	return {
		id: input.id,
		kind: "subagent",
		name: input.name,
		...(input.detail ? { detail: input.detail } : {}),
		canStop: input.canStop ?? true,
		...(input.canSteer !== undefined ? { canSteer: input.canSteer } : {}),
		...(input.canBackground !== undefined
			? { canBackground: input.canBackground }
			: {}),
		subagentStatus: input.status ?? "running",
		startedAtMs: input.startedAtMs,
	};
}

export function promptText(content: { type: string; text?: string }[]): string {
	return content
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join(" ");
}
