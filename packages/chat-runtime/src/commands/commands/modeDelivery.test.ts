import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { FakeHarness } from "../../harness/fake";
import { turn } from "../../testing/fixtures";
import { createTestRuntime } from "../../testing/testRuntime";
import { FAKE_HARNESS, journalEnvelopes } from "../../testing/testUtils";

const draft = [{ type: "text" as const, text: "first" }];

async function fixture() {
	const answers = [
		Promise.withResolvers<boolean>(),
		Promise.withResolvers<boolean>(),
	] as const;
	const calls: string[] = [];
	const requested = Promise.withResolvers<void>();
	class Agent extends FakeHarness {
		override setMode(mode: string) {
			const answer = answers[calls.length];
			calls.push(mode);
			requested.resolve();
			if (!answer) throw new Error("unexpected mode change");
			return answer.promise;
		}
		setConfigOption(_id: string, value: string) {
			return this.setMode(value);
		}
		reportMode(modeId: string) {
			this.emit({ kind: "session", session: { modeId } });
		}
	}
	const agent = new Agent({
		start: [
			{
				kind: "session",
				session: {
					status: "idle",
					harnessSessionId: "native",
					modeId: "full",
					configOptions: [
						{
							id: "permissions",
							label: "Permissions",
							category: "mode",
							currentValue: "full",
							options: [{ id: "review", label: "Review" }],
						},
					],
				},
			},
		],
		turns: [[{ kind: "turn", turn: turn("t1") }]],
	});
	const harnesses = new Map<string, () => FakeHarness>([
		[FAKE_HARNESS, () => agent],
	]);
	const runtime = createTestRuntime({ harnesses });
	const { sessionId } = runtime.commands.createSession({
		commandId: randomUUID(),
		harness: FAKE_HARNESS,
		scopeId: "workspace",
		cwd: "/work",
	});
	const live = runtime.live.require(sessionId);
	await live.whenStarted();
	const command = () => ({ sessionId, commandId: randomUUID() });
	const mode = (modeId = "review") =>
		runtime.commands.setMode({ ...command(), modeId });
	const prompt = () =>
		runtime.commands.prompt({
			...command(),
			clientId: randomUUID(),
			content: draft,
		});
	const resume = () => runtime.commands.resumeQueue(command());
	return {
		runtime,
		live,
		agent,
		answers,
		calls,
		command,
		mode,
		prompt,
		resume,
		harnesses,
		requested: requested.promise,
	};
}

test("an immediate prompt stays journaled and unsent until mode acceptance", async () => {
	const { runtime, live, agent, answers, mode, prompt } = await fixture();
	try {
		const change = mode();
		const { queued, itemId } = prompt();
		expect(queued).toBe(true);
		expect(agent.prompted).toEqual([]);
		expect(live.queueState.prompts[0]?.itemId).toBe(itemId);
		expect(
			journalEnvelopes(runtime, live.sessionId).at(-1)?.event,
		).toMatchObject({
			type: "item",
			item: { id: itemId, queued: true },
		});
		answers[0].resolve(true);
		await change;
		expect(agent.prompted).toEqual([draft]);
		expect(live.queueState.prompts).toHaveLength(0);
	} finally {
		await runtime.dispose();
	}
});

test("a refused mode option keeps the draft paused until a confirmed change and resume", async () => {
	const { runtime, live, agent, answers, command, mode, prompt, resume } =
		await fixture();
	try {
		const change = runtime.commands.setConfigOption({
			...command(),
			configId: "permissions",
			value: "review",
			confirm: true,
		});
		const { itemId } = prompt();
		answers[0].resolve(false);
		await expect(change).rejects.toThrow("did not take");
		expect(live.queueState.paused).toBe(true);
		const edited = [{ type: "text" as const, text: "revised" }];
		runtime.commands.updateQueuedPrompt({
			...command(),
			itemId,
			content: edited,
		});
		runtime.commands.steerQueuedPrompt({ ...command(), itemId });
		resume();
		expect(agent.prompted).toEqual([]);
		expect(live.queueState.prompts[0]?.itemId).toBe(itemId);
		answers[1].resolve(true);
		await mode();
		expect(agent.prompted).toEqual([]);
		resume();
		expect(agent.prompted).toEqual([edited]);
	} finally {
		await runtime.dispose();
	}
});

test("a lost mode reply is uncertain and never authorizes a queued send", async () => {
	const { runtime, live, agent, answers, command, prompt, resume } =
		await fixture();
	try {
		const input = { ...command(), modeId: "review" };
		const change = runtime.commands.setMode(input);
		prompt();
		agent.reportMode("review");
		answers[0].reject(new Error("lost reply"));
		await expect(change).rejects.toThrow("lost reply");
		expect(
			runtime.operations.getByDedupeKey(`setMode:${input.commandId}`)?.state,
		).toBe("uncertain");
		resume();
		expect(agent.prompted).toEqual([]);
		expect(live.queueState).toMatchObject({
			paused: true,
			prompts: [{ content: draft }],
		});
	} finally {
		await runtime.dispose();
	}
});

test("a stale mode acceptance cannot release a prompt ahead of the latest choice", async () => {
	const { runtime, agent, answers, calls, mode, prompt } = await fixture();
	try {
		const older = mode("full");
		const latest = mode("review");
		prompt();
		answers[0].resolve(true);
		await older;
		expect(calls).toEqual(["full", "review"]);
		expect(agent.prompted).toEqual([]);
		answers[1].resolve(true);
		await latest;
		expect(agent.prompted).toEqual([draft]);
	} finally {
		await runtime.dispose();
	}
});

test("a held draft stays blocked on native continuation and ignores a late acknowledgement", async () => {
	const {
		runtime,
		agent,
		live,
		answers,
		mode,
		prompt,
		resume,
		harnesses,
		requested,
	} = await fixture();
	try {
		const change = mode();
		const { itemId } = prompt();
		await requested;
		await runtime.live.disposeAll();
		const next = new FakeHarness({
			turns: [[{ kind: "turn", turn: turn("continued") }]],
		});
		const { sessionId } = live;
		harnesses.set(FAKE_HARNESS, () => next);
		answers[0].resolve(true);
		await expect(change).rejects.toThrow("did not take that mode");
		expect(agent.prompted).toEqual([]);
		runtime.commands.continueSession({
			sessionId,
			harnessSessionId: "native",
			cwd: "/work",
		});
		const restored = runtime.live.require(sessionId);
		await restored.whenStarted();
		resume();
		expect(restored.queueState.prompts.map((p) => p.itemId)).toEqual([itemId]);
		expect(restored.state.modeUnconfirmed).toBe(true);
		expect(next.prompted).toEqual([]);
		await mode();
		resume();
		expect(next.prompted).toEqual([draft]);
	} finally {
		await runtime.dispose();
	}
});
