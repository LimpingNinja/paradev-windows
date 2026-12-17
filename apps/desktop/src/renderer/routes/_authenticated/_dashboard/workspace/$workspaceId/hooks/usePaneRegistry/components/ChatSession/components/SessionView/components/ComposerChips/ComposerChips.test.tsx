import { afterEach, expect, test } from "bun:test";
import type { SessionSnapshot } from "@superset/chat/core";
import type { BackgroundTask, Item, ToolCall } from "@superset/chat/protocol";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import type { LinkedSubagent } from "../../../../utils/linkedSubagents";
import { ComposerChips } from "./ComposerChips";

afterEach(cleanup);

const shell = (id: string): BackgroundTask => ({
	id,
	kind: "process",
	name: `npm run ${id}`,
	canStop: true,
	startedAtMs: Date.now(),
});

const subagent = (id: string): BackgroundTask => ({
	id,
	kind: "subagent",
	name: id,
	canStop: true,
	startedAtMs: Date.now(),
});

const call = (overrides: Partial<ToolCall> = {}): ToolCall => ({
	id: "call-1",
	kind: "tool_call",
	startedAtMs: 1,
	title: "Explore",
	toolKind: "other",
	toolName: "subagent",
	status: "completed",
	content: [],
	subagent: true,
	...overrides,
});

const itemsOf = (...items: Item[]): SessionSnapshot["items"] =>
	new Map(items.map((item) => [item.id, { item, turnId: "t1" }]));

const child = (overrides: Partial<LinkedSubagent> = {}): LinkedSubagent => ({
	childSessionId: "child-1",
	parentSessionId: "session",
	parentItemId: "call-linked",
	title: "Billing review",
	agent: "codex",
	status: "running",
	...overrides,
});

interface ChipsProps {
	backgroundTasks: BackgroundTask[];
	onStopTask?: (taskId: string) => Promise<void>;
	items?: SessionSnapshot["items"];
	linkedSubagents?: LinkedSubagent[];
	onOpenSubagent?: (itemId: string) => void;
	onOpenLinkedSubagent?: (linked: LinkedSubagent) => void;
	onOpenLinkedSubagentTab?: (
		linked: LinkedSubagent,
		detached?: boolean,
	) => void;
	onArchiveLinkedSubagent?: (linked: LinkedSubagent) => Promise<boolean>;
	onDetachLinkedSubagent?: (linked: LinkedSubagent) => Promise<boolean>;
	onStopLinkedSubagent?: (linked: LinkedSubagent) => Promise<boolean>;
}

const chips = ({
	backgroundTasks,
	onStopTask = async () => {},
	items,
	linkedSubagents,
	onOpenSubagent = () => {},
	onOpenLinkedSubagent,
	onOpenLinkedSubagentTab,
	onArchiveLinkedSubagent,
	onDetachLinkedSubagent,
	onStopLinkedSubagent,
}: ChipsProps) => (
	<ComposerChips
		backgroundTasks={backgroundTasks}
		items={items}
		linkedSubagents={linkedSubagents}
		liveRefreshKey={0}
		onArchiveLinkedSubagent={onArchiveLinkedSubagent}
		onDetachLinkedSubagent={onDetachLinkedSubagent}
		onStopLinkedSubagent={onStopLinkedSubagent}
		onMoveToBackground={() => {}}
		onOpenLinkedSubagent={onOpenLinkedSubagent}
		onOpenLinkedSubagentTab={onOpenLinkedSubagentTab}
		onOpenSubagent={onOpenSubagent}
		onStopTask={onStopTask}
		runningTurnId={null}
		sessionId="session"
		terminalId="terminal"
	/>
);

const click = (element: HTMLElement) =>
	act(() => {
		fireEvent.click(element);
	});

const openList = (name: RegExp) => click(screen.getByRole("button", { name }));

test("a list left open when its last task ended stays closed for the next task", () => {
	const view = render(chips({ backgroundTasks: [shell("dev")] }));
	openList(/Background/);
	expect(screen.queryByText("npm run dev")).not.toBeNull();

	view.rerender(chips({ backgroundTasks: [] }));
	view.rerender(chips({ backgroundTasks: [shell("build")] }));

	expect(screen.queryByRole("button", { name: /Background/ })).not.toBeNull();
	expect(screen.queryByText("npm run build")).toBeNull();
});

test("opening the list focuses the list itself, not a stop button", () => {
	render(chips({ backgroundTasks: [shell("dev")] }));
	openList(/Background/);
	expect(document.activeElement?.getAttribute("role")).toBe("dialog");
	expect(document.activeElement?.textContent).toContain("npm run dev");
});

test("a second click on stop while the first is pending sends no request", () => {
	const stops: string[] = [];
	render(
		chips({
			backgroundTasks: [shell("dev")],
			onStopTask: (taskId) => {
				stops.push(taskId);
				return new Promise(() => {});
			},
		}),
	);
	openList(/Background/);
	const stop = screen.getByRole("button", { name: "Stop npm run dev" });
	click(stop);
	click(stop);
	expect(stops).toEqual(["dev"]);
});

test("a running subagent opens the native child from its row", () => {
	const opened: string[] = [];
	render(
		chips({
			backgroundTasks: [subagent("review"), shell("dev")],
			onOpenSubagent: (itemId) => opened.push(itemId),
		}),
	);
	openList(/Subagents/);
	click(screen.getByRole("button", { name: "Open review" }));
	expect(opened).toEqual(["review"]);
});

test("a finished child from an earlier turn stays listed until archived", async () => {
	render(
		chips({
			backgroundTasks: [],
			items: itemsOf(call()),
		}),
	);
	openList(/Subagents · 1/);
	expect(screen.queryByText("Explore")).not.toBeNull();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: /Archive finished/ }));
	});
	expect(screen.queryByRole("button", { name: /Subagents/ })).toBeNull();
});

test("a linked child that needs input leads the pill and opens on a row click", () => {
	const opened: LinkedSubagent[] = [];
	const waiting = child({
		needsInput: true,
		modelId: "gpt-5",
		canManage: true,
	});
	render(
		chips({
			backgroundTasks: [subagent("review")],
			linkedSubagents: [waiting],
			onOpenLinkedSubagent: (linked) => opened.push(linked),
		}),
	);
	const pill = screen.getByRole("button", { name: /Needs input 1/ });
	click(pill);
	expect(screen.queryByText("Needs input")).not.toBeNull();
	expect(screen.queryByText(/gpt-5/)).not.toBeNull();
	click(screen.getByRole("button", { name: "Open Billing review" }));
	expect(opened).toEqual([waiting]);
});

test("a managed linked child can open in a tab, detach and archive", async () => {
	const calls: string[] = [];
	const done = child({ status: "completed", canManage: true });
	render(
		chips({
			backgroundTasks: [],
			linkedSubagents: [done],
			onOpenLinkedSubagentTab: (linked, detached) =>
				calls.push(`tab:${linked.childSessionId}:${detached === true}`),
			onArchiveLinkedSubagent: async (linked) => {
				calls.push(`archive:${linked.childSessionId}`);
				return true;
			},
			onDetachLinkedSubagent: async (linked) => {
				calls.push(`detach:${linked.childSessionId}`);
				return true;
			},
		}),
	);
	openList(/Subagents/);
	click(screen.getByRole("button", { name: "Open Billing review in a tab" }));
	openList(/Subagents/);
	await act(async () => {
		fireEvent.click(
			screen.getByRole("button", { name: "Detach Billing review" }),
		);
	});
	openList(/Subagents/);
	await act(async () => {
		fireEvent.click(
			screen.getByRole("button", { name: "Archive Billing review" }),
		);
	});
	expect(calls).toEqual([
		"tab:child-1:false",
		"detach:child-1",
		"archive:child-1",
	]);
	expect(screen.queryByRole("button", { name: /Subagents/ })).toBeNull();
});

test("a running or waiting linked child can stop, a finished one cannot", async () => {
	const stopped: string[] = [];
	const stop = async (linked: LinkedSubagent) => {
		stopped.push(linked.childSessionId);
		return true;
	};
	render(
		chips({
			backgroundTasks: [],
			linkedSubagents: [
				child({ needsInput: true }),
				child({
					childSessionId: "child-2",
					parentItemId: "call-other",
					title: "Done review",
					status: "completed",
				}),
			],
			onStopLinkedSubagent: stop,
		}),
	);
	openList(/Subagents/);
	expect(screen.queryByRole("button", { name: "Stop Done review" })).toBeNull();
	await act(async () => {
		fireEvent.click(
			screen.getByRole("button", { name: "Stop Billing review" }),
		);
	});
	expect(stopped).toEqual(["child-1"]);
});

test("an unmanaged linked child hides archive and detach", () => {
	render(
		chips({
			backgroundTasks: [],
			linkedSubagents: [child({ status: "completed" })],
			onArchiveLinkedSubagent: async () => true,
			onDetachLinkedSubagent: async () => true,
		}),
	);
	openList(/Subagents/);
	expect(
		screen.queryByRole("button", { name: "Archive Billing review" }),
	).toBeNull();
	expect(
		screen.queryByRole("button", { name: "Detach Billing review" }),
	).toBeNull();
	expect(screen.queryByRole("button", { name: /Archive finished/ })).toBeNull();
});
