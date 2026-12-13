import { afterEach, expect, test } from "bun:test";
import type { ToolCall } from "@superset/chat/protocol";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { LinkedSubagent } from "../../../../utils/linkedSubagents";
import { LinkedSubagentRow } from "./LinkedSubagentRow";

afterEach(cleanup);

const item: ToolCall = {
	id: "call-1",
	kind: "tool_call",
	startedAtMs: 1,
	title: "Delegate the billing review",
	toolKind: "other",
	toolName: "paradev_subagent",
	status: "running",
	content: [],
	subagent: true,
};

const linked: LinkedSubagent = {
	childSessionId: "child-1",
	parentSessionId: "parent-1",
	parentItemId: "call-1",
	title: "Billing review",
	agent: "codex",
	status: "running",
};

test("a running linked child reads as started and opens its chat", () => {
	let opened = 0;
	const view = render(
		<LinkedSubagentRow
			item={item}
			linked={linked}
			onOpen={() => {
				opened += 1;
			}}
		/>,
	);
	expect(view.container.textContent).toContain(
		"Billing review started working",
	);
	expect(view.container.textContent).toContain("codex");
	fireEvent.click(view.getByRole("button", { name: "Open Billing review" }));
	expect(opened).toBe(1);
});

test("a settled linked child reads as finished, failed or stopped", () => {
	const finished = render(
		<LinkedSubagentRow
			item={item}
			linked={{ ...linked, status: "completed" }}
			onOpen={() => {}}
		/>,
	);
	expect(finished.container.textContent).toContain("Billing review finished");
	cleanup();

	const failed = render(
		<LinkedSubagentRow
			item={{ ...item, status: "failed" }}
			linked={{ ...linked, status: "failed" }}
			onOpen={() => {}}
		/>,
	);
	expect(failed.container.textContent).toContain("Billing review failed");
	cleanup();

	const stopped = render(
		<LinkedSubagentRow
			item={{ ...item, status: "canceled" }}
			linked={{ ...linked, status: "cancelled" }}
			onOpen={() => {}}
		/>,
	);
	expect(stopped.container.textContent).toContain("Billing review stopped");
});

test("a config UUID is never shown or used as the preset", () => {
	const view = render(
		<LinkedSubagentRow
			item={item}
			linked={{
				...linked,
				agent: "3f6b2f10-4f6a-4f3a-9f0a-2f6d1a5c8e21",
				presetId: "codex",
				agentConfigId: "config-b",
			}}
			onOpen={() => {}}
		/>,
	);
	expect(view.container.textContent).toContain("codex");
	expect(view.container.textContent).not.toContain(
		"3f6b2f10-4f6a-4f3a-9f0a-2f6d1a5c8e21",
	);
});

test("the call title is used until the host names the child", () => {
	const view = render(
		<LinkedSubagentRow
			item={item}
			linked={{ ...linked, title: "", agent: "" }}
			onOpen={() => {}}
		/>,
	);
	expect(view.container.textContent).toContain(
		"Delegate the billing review started working",
	);
});
