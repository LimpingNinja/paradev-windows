import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CliContext } from "../command";
import { withLocalHostService } from "../host/test-helpers";

process.env.NODE_ENV = "test";
const { default: middleware } = await import("../../commands/middleware");
const { resolveLocalWorkspaceTarget, resolveServeBackend } = await import(
	"./localTarget"
);

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const UNKNOWN_WORKSPACE_ID = "00000000-0000-4000-8000-000000000099";
const PARENT_ID = "parent-session-1";
const CHILD_ID = "child-session-1";

const ENV_KEYS = [
	"SUPERSET_API_KEY",
	"PARADEV_API_KEY",
	"SUPERSET_ORGANIZATION_ID",
	"SUPERSET_WORKSPACE_ID",
	"SUPERSET_SANDBOX_WORKSPACE_ID",
] as const;
const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
	for (const key of ENV_KEYS) {
		savedEnv.set(key, process.env[key]);
		delete process.env[key];
	}
});
afterEach(() => {
	for (const key of ENV_KEYS) {
		const value = savedEnv.get(key);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

withLocalHostService("org-local", {
	"workspace.list": () => [{ id: WORKSPACE_ID, name: "ws-1" }],
	"subagents.list": (input) => [
		{
			childSessionId: CHILD_ID,
			parentSessionId: input.parentSessionId,
			parentItemId: "item-1",
			title: "Review diff",
			agent: "codex",
			status: "running",
		},
	],
	"subagents.stop": (input) => ({
		childSessionId: input.childSessionId,
		stopped: false,
	}),
});

function signedOutContext(): CliContext {
	return {
		config: {},
		bearer: "",
		authSource: "signed_out",
		api: (() => {
			throw new Error("API must not be used for a local host");
		}) as never,
	} as CliContext;
}

describe("subagents serve on a packaged local host", () => {
	test("middleware lets serve run signed out, but not the other subagents commands", async () => {
		const ctx = (await middleware({
			options: {},
			commandPath: ["subagents", "serve"],
			next: async (params: { ctx: unknown }) => params.ctx,
		} as never)) as { bearer: string; authSource: string };
		expect(ctx.bearer).toBe("");
		expect(ctx.authSource).toBe("signed_out");

		await expect(
			middleware({
				options: {},
				commandPath: ["subagents", "create"],
				next: async (params: { ctx: unknown }) => params.ctx,
			} as never),
		).rejects.toThrow(/Not logged in/);
	});

	test("resolves the workspace through the live local manifest with no login and no stored organization", async () => {
		const backend = await resolveServeBackend(
			signedOutContext(),
			{},
			WORKSPACE_ID,
		);
		const listed = await backend.list({
			workspaceId: WORKSPACE_ID,
			parentSessionId: PARENT_ID,
		});
		expect(listed).toEqual([
			{
				childSessionId: CHILD_ID,
				parentSessionId: PARENT_ID,
				parentItemId: "item-1",
				title: "Review diff",
				agent: "codex",
				status: "running",
			},
		]);
		const stopped = await backend.stop({
			workspaceId: WORKSPACE_ID,
			childSessionId: CHILD_ID,
		});
		expect(stopped).toEqual({ childSessionId: CHILD_ID, stopped: false });
	});

	test("a workspace that is not on the live local host is named as such", async () => {
		await expect(
			resolveLocalWorkspaceTarget({
				organizationId: undefined,
				userJwt: "",
				api: signedOutContext().api,
				workspaceId: UNKNOWN_WORKSPACE_ID,
			}),
		).rejects.toThrow(/Workspace not found on this host/);
	});
});
