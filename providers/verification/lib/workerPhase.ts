import { join } from "node:path";
import { readProviderStore } from "../../../packages/agent-setup/src/provider-store";
import {
	createProviderWorker,
	queryProviderWorker,
} from "../../../packages/chat-runtime/src/providerWorker";
import { providerEnvironment } from "../../../packages/host-service/src/chat-v3/providers/adapter";
import {
	NATIVE_SESSION_PREFIX,
	PROVIDER_ID,
	type Runtime,
	type VerificationContext,
} from "./context";
import { assert, type Checker } from "./evidence";

type Ev = {
	kind: string;
	session?: Record<string, unknown> & {
		configOptions?: {
			id: string;
			currentValue?: string;
			options: { id: string }[];
		}[];
		backgroundTasks?: { id: string; subagentStatus?: string }[];
		availableCommands?: { name: string }[];
		availableModes?: { id: string }[];
		harnessSessionId?: string;
		status?: string;
	};
	item?: { kind: string; text?: string };
	turn?: { status: string };
};

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function exerciseRuntime(
	ctx: VerificationContext,
	runtime: Runtime,
	entry: string,
): Promise<string> {
	const options = {
		runtime: runtime.path,
		entry,
		command: "example-agent",
		cwd: ctx.scratch,
		env: providerEnvironment(process.env, [], "example-agent"),
		pluginMcpServers: () => [],
		resolveAttachment: async () => null,
	};
	const models = (await queryProviderWorker(options, "models")) as {
		availability: string;
		defaultModel?: string;
		models: { id: string }[];
	};
	assert.equal(models.availability, "reported");
	assert.deepEqual(
		models.models.map((m) => m.id),
		["example-1", "example-2"],
	);
	assert.equal(models.defaultModel, "example-1");
	const quota = (await queryProviderWorker(options, "quota")) as {
		accountKey: string;
		status: string;
		windows: { id: string; usedPercent: number }[];
	}[];
	assert.equal(quota.length, 1);
	assert.equal(quota[0]?.accountKey, "example-demo-account");
	assert.equal(quota[0]?.status, "ok");
	assert.deepEqual(
		quota[0]?.windows.map((w) => [w.id, w.usedPercent]),
		[
			["daily", 3],
			["weekly", 12],
		],
	);
	const history = (await queryProviderWorker(options, "history", {
		days: 30,
		cutoffMs: 0,
	})) as unknown[];
	assert.deepEqual(history, [], "example history is a typed empty result");

	let pid: number | undefined;
	let nativeId = "";
	const adapter = createProviderWorker({
		...options,
		onSpawn: (spawned) => {
			pid = spawned;
		},
	});
	const seen: Ev[] = [];
	try {
		const iterator = adapter
			.start({ cwd: ctx.scratch })
			[Symbol.asyncIterator]() as AsyncIterator<Ev>;
		const next = async (): Promise<Ev> => {
			const result = await Promise.race([
				iterator.next(),
				new Promise<never>((_resolve, reject) =>
					setTimeout(() => reject(new Error("worker event timed out")), 15_000),
				),
			]);
			if (result.done) throw new Error("worker event stream ended early");
			seen.push(result.value);
			return result.value;
		};
		const until = async (what: string, match: (ev: Ev) => boolean) => {
			for (let i = 0; i < 60; i++) {
				const ev = await next();
				if (match(ev)) return ev;
			}
			throw new Error(`did not observe ${what}`);
		};
		const replyText = async (): Promise<string> => {
			const ev = await until(
				"agent reply",
				(e) => e.kind === "item" && e.item?.kind === "agent_message",
			);
			await until(
				"turn completion",
				(e) => e.kind === "turn" && e.turn?.status === "completed",
			);
			return ev.item?.text ?? "";
		};

		const first = await next();
		assert.equal(first.kind, "session");
		assert.equal(first.session?.status, "idle");
		nativeId = first.session?.harnessSessionId ?? "";
		assert.ok(
			nativeId.startsWith(NATIVE_SESSION_PREFIX),
			"fresh session mints its own native session id",
		);
		assert.deepEqual(
			first.session?.configOptions?.map((o) => o.id),
			["model", "tone", "depth"],
		);
		assert.deepEqual(
			first.session?.availableCommands?.map((c) => c.name),
			["summarize", "outline", "research"],
		);
		assert.deepEqual(
			first.session?.availableModes?.map((m) => m.id),
			["collaborate", "review"],
		);

		adapter.prompt([{ type: "text", text: "hello verification" }]);
		assert.ok(
			(await replyText()).includes(
				"[balanced/standard] hello verification (via example-agent)",
			),
		);

		assert.equal(await adapter.setConfigOption?.("tone", "verbose"), true);
		const verbose = await until(
			"verbose controls",
			(e) =>
				e.kind === "session" &&
				e.session?.configOptions?.some(
					(o) => o.id === "tone" && o.currentValue === "verbose",
				) === true,
		);
		assert.deepEqual(
			verbose.session?.configOptions
				?.find((o) => o.id === "depth")
				?.options.map((o) => o.id),
			["standard", "deep"],
			"depth choices depend on tone",
		);
		assert.equal(await adapter.setConfigOption?.("depth", "brief"), false);
		assert.equal(await adapter.setConfigOption?.("depth", "deep"), true);
		await until(
			"deep depth",
			(e) =>
				e.session?.configOptions?.some(
					(o) => o.id === "depth" && o.currentValue === "deep",
				) === true,
		);
		assert.equal(await adapter.setConfigOption?.("tone", "concise"), true);
		const concise = await until(
			"concise controls",
			(e) =>
				e.session?.configOptions?.some(
					(o) => o.id === "tone" && o.currentValue === "concise",
				) === true,
		);
		assert.equal(
			concise.session?.configOptions?.find((o) => o.id === "depth")
				?.currentValue,
			"brief",
			"invalid depth is coerced by the provider, not the host",
		);
		assert.equal(await adapter.setConfigOption?.("model", "example-2"), true);
		await until(
			"model switch",
			(e) =>
				e.session?.configOptions?.some(
					(o) => o.id === "model" && o.currentValue === "example-2",
				) === true,
		);
		assert.equal(await adapter.setConfigOption?.("model", "nope"), false);
		assert.equal(
			await adapter.setConfigOption?.("unknown-control", "x"),
			false,
		);
		assert.equal(await adapter.setMode("review"), true);
		await until("mode switch", (e) => e.session?.modeId === "review");
		assert.equal(await adapter.setMode("bogus"), false);
		assert.equal(
			await adapter.steer?.([{ type: "text", text: "accept-steer now" }]),
			true,
		);
		assert.equal(
			await adapter.steer?.([{ type: "text", text: "later" }]),
			false,
		);

		adapter.prompt([{ type: "text", text: "/summarize pricing" }]);
		assert.ok(
			(await replyText()).includes("[concise/brief] Summary of pricing"),
		);

		adapter.prompt([{ type: "text", text: "research: provider controls" }]);
		const withTask = await until(
			"background task",
			(e) => (e.session?.backgroundTasks?.length ?? 0) > 0,
		);
		const taskId = withTask.session?.backgroundTasks?.[0]?.id;
		assert.ok(taskId, "research task id");
		assert.ok((await replyText()).includes(`Research started (${taskId})`));
		assert.equal(
			await adapter.steerSubagent?.(taskId, [
				{ type: "text", text: "focus on controls" },
			]),
			true,
		);
		await until("steered task", (e) => e.kind === "session");
		assert.equal(await adapter.backgroundSubagent?.(taskId), true);
		assert.equal(await adapter.stopBackgroundTask?.(taskId), true);
		const stopped = await until(
			"stopped task",
			(e) =>
				e.session?.backgroundTasks?.some(
					(t) => t.id === taskId && t.subagentStatus === "stopped",
				) === true,
		);
		assert.ok(stopped);
		assert.equal(await adapter.stopBackgroundTask?.("missing-task"), false);

		assert.equal(await adapter.fork?.(), `${nativeId}-fork-1`);
		const selections = await adapter.startSelections?.();
		assert.equal(selections?.modeId, "review");
		assert.equal(selections?.modelId, "example-2");
		const discovered = await adapter.discoverModels?.(ctx.scratch);
		assert.deepEqual(
			discovered?.map((o) => o.id),
			["model", "tone", "depth"],
		);
		const sessions = await adapter.discoverSessions?.({ cwd: ctx.scratch });
		assert.equal(sessions?.supported, true);
		assert.equal(sessions?.sessions[0]?.sessionId, nativeId);
	} finally {
		await adapter.dispose();
	}
	if (pid !== undefined) {
		const deadline = Date.now() + 5000;
		while (alive(pid) && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.equal(alive(pid), false, "worker process must exit after dispose");
	}

	const resumed = createProviderWorker(options);
	try {
		const iterator = resumed
			.start({
				cwd: ctx.scratch,
				resume: { harnessSessionId: nativeId },
			})
			[Symbol.asyncIterator]() as AsyncIterator<Ev>;
		const first = (await iterator.next()).value as Ev;
		assert.equal(
			first.session?.harnessSessionId,
			nativeId,
			"resume keeps the native session id",
		);
		resumed.prompt([{ type: "text", text: "after restore" }]);
		let restoredReply = "";
		for (let i = 0; i < 20; i++) {
			const ev = (await iterator.next()).value as Ev;
			if (ev.kind === "item") restoredReply = ev.item?.text ?? "";
			if (ev.kind === "turn" && ev.turn?.status === "completed") break;
		}
		assert.ok(restoredReply.includes("after restore"));
	} finally {
		await resumed.dispose();
	}
	return `models=2 quotaWindows=2 history=0 events=${seen.length} resume=${nativeId}`;
}

export async function workerPhase(
	ctx: VerificationContext,
	check: Checker,
): Promise<void> {
	const installed = readProviderStore(ctx.home).find(
		(p) => p.manifest.id === PROVIDER_ID,
	);
	if (!installed) {
		check.skip(
			"worker runtimes",
			"provider is not installed, so the store phase must be fixed first",
		);
		return;
	}
	const entry = join(installed.directory, "worker.mjs");
	for (const runtime of ctx.runtimes) {
		await check.check(
			`installed worker under ${runtime.label} (${runtime.version ?? "version unknown"})`,
			() => exerciseRuntime(ctx, runtime, entry),
		);
	}
}
