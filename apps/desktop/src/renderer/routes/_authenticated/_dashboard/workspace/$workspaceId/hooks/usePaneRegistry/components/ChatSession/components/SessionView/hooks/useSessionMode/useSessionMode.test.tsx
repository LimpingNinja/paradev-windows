import { afterEach, expect, mock, test } from "bun:test";
import { type ChatTransport, createSessionClient } from "@superset/chat/client";
import {
	createChatCallerFactory,
	createChatRouter,
} from "@superset/chat-runtime";
import {
	createTestRuntime,
	FAKE_HARNESS,
	fakeHarnessRegistry,
	turn,
} from "@superset/chat-runtime/testing";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { ModePicker } from "renderer/routes/_authenticated/components/AgentComposer/components/ModePicker";
import { useSessionMode } from "./useSessionMode";

afterEach(cleanup);

test("after a refused downgrade, reselecting the current mode lets the user resume", async () => {
	const apply = Promise.withResolvers<void>();
	const modes = [
		{ id: "collaborate", label: "Collaborate" },
		{ id: "review", label: "Review" },
	];
	const { harnesses, adapters } = fakeHarnessRegistry({
		start: [
			{
				kind: "session",
				session: {
					status: "idle",
					modeId: "collaborate",
					availableModes: modes,
				},
			},
		],
		turns: [[{ kind: "turn", turn: turn("first") }]],
	});
	const runtime = createTestRuntime({ harnesses });
	const transport = createChatCallerFactory(
		createChatRouter(runtime, { resolveCwd: () => "/work" }),
	)({});
	const { sessionId } = await transport.createSession({
		commandId: crypto.randomUUID(),
		workspaceId: "workspace",
		harness: FAKE_HARNESS,
	});
	const live = runtime.live.require(sessionId);
	await live.whenStarted();
	const agent = adapters[0];
	if (!agent) throw new Error("missing adapter");
	const setMode = mock(async (modeId: string) => {
		if (modeId === "review") return false;
		await apply.promise;
		return true;
	});
	agent.setMode = setMode;
	const saved = mock((_id: string) => {});
	const client = createSessionClient({
		sessionId,
		streamBaseUrl: "ws://test",
		createSocket: () => {
			throw new Error("unexpected connection");
		},
		transport: transport as ChatTransport,
	});
	function Picker() {
		const state = useSessionMode({ client, onModeChange: saved });
		return (
			<ModePicker
				modes={modes}
				currentModeId="collaborate"
				modeUnconfirmed={state.modeUnconfirmed}
				onSelect={state.onSetMode}
			/>
		);
	}
	try {
		render(<Picker />);
		async function choose(name: RegExp) {
			fireEvent.keyDown(screen.getByRole("button"), { key: "ArrowDown" });
			await act(async () => {
				fireEvent.click(screen.getByRole("menuitem", { name }));
			});
		}
		await choose(/Collaborate/);
		expect(setMode).not.toHaveBeenCalled();
		await choose(/Review/);
		expect(saved).not.toHaveBeenCalled();
		expect(screen.getByRole("button").textContent).toContain("Collaborate");
		const content = [{ type: "text" as const, text: "Keep my draft" }];
		const { itemId } = runtime.commands.prompt({
			commandId: crypto.randomUUID(),
			sessionId,
			clientId: "draft",
			content,
		});
		expect(live.queueState).toMatchObject({
			paused: true,
			prompts: [{ itemId, content }],
		});
		await expect(client.resumeQueue()).rejects.toThrow("did not take");
		await choose(/Collaborate/);
		expect(setMode.mock.calls.map(([modeId]) => modeId)).toEqual([
			"review",
			"collaborate",
		]);
		expect(agent.prompted).toEqual([]);
		await act(async () => {
			apply.resolve();
		});
		expect(saved).toHaveBeenCalledWith("collaborate");
		expect(agent.prompted).toEqual([]);
		await client.resumeQueue();
		expect(agent.prompted).toEqual([content]);
		expect(live.queueState.prompts).toHaveLength(0);
	} finally {
		client.close();
		await runtime.dispose();
	}
});
