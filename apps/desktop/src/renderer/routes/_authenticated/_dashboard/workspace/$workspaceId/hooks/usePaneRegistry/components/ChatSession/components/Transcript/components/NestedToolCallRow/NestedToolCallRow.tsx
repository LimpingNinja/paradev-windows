import type { ToolCall } from "@superset/chat/protocol";
import { isParadevSubagentCall } from "../../../../utils/linkedSubagents";
import { useNestedItems } from "../../providers/NestedItemsProvider";
import { subagentLines } from "../../utils/subagentLines";
import { ChildItemsList } from "../ChildItemsList";
import { LinkedSubagentRow } from "../LinkedSubagentRow";
import { SubagentEventLine } from "../SubagentEventLine";
import { ToolCallRow } from "../ToolCallRow";

export function NestedToolCallRow({ item }: { item: ToolCall }) {
	const { childrenByParent, linkedSubagents, openLinkedSubagent } =
		useNestedItems();
	const linked = isParadevSubagentCall(item)
		? linkedSubagents?.get(item.id)
		: undefined;
	if (linked && openLinkedSubagent) {
		return (
			<LinkedSubagentRow
				item={item}
				linked={linked}
				onOpen={() => openLinkedSubagent(linked)}
			/>
		);
	}
	const children = childrenByParent.get(item.id);
	const lines = subagentLines(item, children);
	if (lines)
		return (
			<>
				{lines.map((line) => (
					<SubagentEventLine item={line} key={line.id} />
				))}
			</>
		);
	if (!children || children.length === 0) return <ToolCallRow item={item} />;
	return (
		<>
			<ToolCallRow item={item} />
			<ChildItemsList parentId={item.id} />
		</>
	);
}
