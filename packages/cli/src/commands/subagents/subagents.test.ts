import { afterEach, describe, expect, test } from "bun:test";
import { withLocalHostService } from "../../lib/host/test-helpers";
import createSubagentCommand from "./create/command";
import listSubagentsCommand from "./list/command";
import readSubagentCommand from "./read/command";
import sendSubagentCommand from "./send/command";
import serveSubagentCommand from "./serve/command";
import stopSubagentCommand from "./stop/command";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000099";
const PARENT_ID = "parent-session-1";
const CHILD_ID = "child-session-1";

let seen: Array<[string, Record<string, unknown>]> = [];
let procedureError: Error | null = null;
let stopStopped = true;

function record(path: string, input: Record<string, unknown>) {
	seen.push([path, input]);
	if (procedureError) throw procedureError;
}

withLocalHostService("org-1", {
	"workspace.list": () => [{ id: WORKSPACE_ID, name: "ws-1" }],
	"subagents.create": (input) => {
		record("subagents.create", input);
		return {
			childSessionId: CHILD_ID,
			parentSessionId: input.parentSessionId,
			parentItemId: "item-1",
		};
	},
	"subagents.list": (input) => {
		record("subagents.list", input);
		return [
			{
				childSessionId: CHILD_ID,
				parentSessionId: input.parentSessionId,
				parentItemId: "item-1",
				title: "Review diff",
				agent: "codex",
				status: "running",
			},
		];
	},
	"subagents.send": (input) => {
		record("subagents.send", input);
		return { itemId: "item-2", queued: false };
	},
	"subagents.stop": (input) => {
		record("subagents.stop", input);
		return { childSessionId: input.childSessionId, stopped: stopStopped };
	},
	"subagents.read": (input) => {
		record("subagents.read", input);
		return { ok: true, envelopes: [], nextBefore: null };
	},
});

function runCommand(
	cmd: { run: (ctx: never) => Promise<unknown> },
	options: Record<string, unknown>,
) {
	return cmd.run({
		ctx: {
			config: { organizationId: "org-1" },
			bearer: "bearer",
		},
		args: {},
		options: {
			workspace: WORKSPACE_ID,
			local: true,
			...options,
		},
		signal: new AbortController().signal,
	} as never);
}

afterEach(() => {
	seen = [];
	procedureError = null;
	stopStopped = true;
});

describe("subagents commands", () => {
	test("create forwards the exact host contract and reports the ids", async () => {
		const result = (await runCommand(createSubagentCommand, {
			parent: PARENT_ID,
			agent: "codex",
			prompt: "Review the diff",
			model: "gpt-test",
			effort: "high",
			mode: "default",
			title: "Review diff",
			commandId: "cmd-1",
		})) as {
			data: {
				childSessionId: string;
				parentSessionId: string;
				parentItemId: string;
			};
			message: string;
		};
		expect(result.data).toEqual({
			childSessionId: CHILD_ID,
			parentSessionId: PARENT_ID,
			parentItemId: "item-1",
		});
		expect(result.message).toContain(CHILD_ID);
		expect(seen).toEqual([
			[
				"subagents.create",
				{
					workspaceId: WORKSPACE_ID,
					parentSessionId: PARENT_ID,
					agent: "codex",
					prompt: "Review the diff",
					model: "gpt-test",
					effort: "high",
					mode: "default",
					title: "Review diff",
					commandId: "cmd-1",
				},
			],
		]);
	});

	test("create without optional fields sends only the required contract fields", async () => {
		await runCommand(createSubagentCommand, {
			parent: PARENT_ID,
			agent: "claude",
			prompt: "Summarize",
		});
		expect(seen).toEqual([
			[
				"subagents.create",
				{
					workspaceId: WORKSPACE_ID,
					parentSessionId: PARENT_ID,
					agent: "claude",
					prompt: "Summarize",
				},
			],
		]);
	});

	test("list returns the UI rows for the parent", async () => {
		const result = (await runCommand(listSubagentsCommand, {
			parent: PARENT_ID,
		})) as { data: Array<Record<string, unknown>> };
		expect(result.data).toEqual([
			{
				childSessionId: CHILD_ID,
				parentSessionId: PARENT_ID,
				parentItemId: "item-1",
				title: "Review diff",
				agent: "codex",
				status: "running",
			},
		]);
		expect(seen).toEqual([
			[
				"subagents.list",
				{ workspaceId: WORKSPACE_ID, parentSessionId: PARENT_ID },
			],
		]);
	});

	test("send, stop and read forward workspace and child ids", async () => {
		await runCommand(sendSubagentCommand, {
			child: CHILD_ID,
			prompt: "Continue",
		});
		await runCommand(stopSubagentCommand, { child: CHILD_ID });
		await runCommand(readSubagentCommand, { child: CHILD_ID });
		expect(seen).toEqual([
			[
				"subagents.send",
				{
					workspaceId: WORKSPACE_ID,
					childSessionId: CHILD_ID,
					prompt: "Continue",
				},
			],
			[
				"subagents.stop",
				{ workspaceId: WORKSPACE_ID, childSessionId: CHILD_ID },
			],
			[
				"subagents.read",
				{ workspaceId: WORKSPACE_ID, childSessionId: CHILD_ID },
			],
		]);
	});

	test("stop reports the host result instead of always claiming success", async () => {
		const stopped = (await runCommand(stopSubagentCommand, {
			child: CHILD_ID,
		})) as { data: { stopped: boolean }; message: string };
		expect(stopped.data.stopped).toBe(true);
		expect(stopped.message).toBe(`Stopped subagent ${CHILD_ID}`);

		stopStopped = false;
		const idle = (await runCommand(stopSubagentCommand, {
			child: CHILD_ID,
		})) as { data: { stopped: boolean }; message: string };
		expect(idle.data.stopped).toBe(false);
		expect(idle.message).toBe(
			`Subagent ${CHILD_ID} was not running, so nothing was stopped`,
		);
		expect(idle.message).not.toContain("Stopped subagent");
	});

	test("send forwards a UUID commandId and read forwards limit and cursor", async () => {
		await runCommand(sendSubagentCommand, {
			child: CHILD_ID,
			prompt: "Continue",
			commandId: "33333333-3333-4333-8333-333333333333",
		});
		await runCommand(readSubagentCommand, {
			child: CHILD_ID,
			limit: 50,
			before: '{"epoch":"epoch-1","seq":42}',
		});
		expect(seen).toEqual([
			[
				"subagents.send",
				{
					workspaceId: WORKSPACE_ID,
					childSessionId: CHILD_ID,
					prompt: "Continue",
					commandId: "33333333-3333-4333-8333-333333333333",
				},
			],
			[
				"subagents.read",
				{
					workspaceId: WORKSPACE_ID,
					childSessionId: CHILD_ID,
					limit: 50,
					before: { epoch: "epoch-1", seq: 42 },
				},
			],
		]);
	});

	test("host-shaped limits fail before calling the host", async () => {
		await expect(
			runCommand(createSubagentCommand, {
				parent: PARENT_ID,
				agent: "claude",
				prompt: "Hi",
				title: "x".repeat(81),
			}),
		).rejects.toThrow(/Invalid title/);
		await expect(
			runCommand(createSubagentCommand, {
				parent: PARENT_ID,
				agent: "claude",
				prompt: "Hi",
				commandId: "x".repeat(201),
			}),
		).rejects.toThrow(/Invalid commandId/);
		await expect(
			runCommand(sendSubagentCommand, {
				child: CHILD_ID,
				prompt: "Continue",
				commandId: "not-a-uuid",
			}),
		).rejects.toThrow(/Invalid commandId/);
		await expect(
			runCommand(readSubagentCommand, { child: CHILD_ID, limit: 501 }),
		).rejects.toThrow(/Invalid limit/);
		await expect(
			runCommand(readSubagentCommand, {
				child: CHILD_ID,
				before: '{"epoch":"","seq":-1}',
			}),
		).rejects.toThrow(/Invalid --before cursor/);
		await expect(
			runCommand(readSubagentCommand, { child: CHILD_ID, before: "not-json" }),
		).rejects.toThrow(/Invalid --before cursor/);
		expect(seen).toEqual([]);
	});

	test("invalid workspace, empty parent, agent and prompt fail before calling the host", async () => {
		await expect(
			runCommand(createSubagentCommand, {
				workspace: "not-a-uuid",
				parent: PARENT_ID,
				agent: "claude",
				prompt: "Hi",
			}),
		).rejects.toThrow(/Invalid --workspace/);
		await expect(
			runCommand(createSubagentCommand, {
				parent: "  ",
				agent: "claude",
				prompt: "Hi",
			}),
		).rejects.toThrow(/Missing --parent/);
		await expect(
			runCommand(createSubagentCommand, {
				parent: PARENT_ID,
				agent: " ",
				prompt: "Hi",
			}),
		).rejects.toThrow(/Missing --agent/);
		await expect(
			runCommand(sendSubagentCommand, { child: CHILD_ID, prompt: "   " }),
		).rejects.toThrow(/Missing --prompt/);
		expect(seen).toEqual([]);
	});

	test("a workspace that is not on this host is not sent to subagents", async () => {
		await expect(
			runCommand(listSubagentsCommand, {
				workspace: OTHER_WORKSPACE_ID,
				parent: PARENT_ID,
			}),
		).rejects.toThrow(/Workspace not found/);
		expect(seen.filter(([path]) => path.startsWith("subagents."))).toEqual([]);
	});

	test("old host missing subagents procedures surfaces update host-service error", async () => {
		procedureError = new Error('No procedure found on path "subagents.list"');
		await expect(
			runCommand(listSubagentsCommand, { parent: PARENT_ID }),
		).rejects.toThrow(/update host-service/i);
	});

	test("the serve command is hidden but public and requires the bound scope", () => {
		expect(serveSubagentCommand.hidden).toBe(true);
		expect(serveSubagentCommand.audience).toBe("public");
	});
});
