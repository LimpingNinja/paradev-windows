import { describe, expect, test } from "bun:test";
import {
	classifyMode,
	modeRank,
	requireChildWithinParentCeiling,
	resolveChildMode,
	type SubagentProviderDescriptor,
} from "./modeCeiling";

const devin: SubagentProviderDescriptor = {
	id: "devin",
	harness: "devin-acp",
	state: "ready",
	startModes: {
		modes: [
			{ id: "accept-edits" },
			{ id: "smart" },
			{ id: "ask" },
			{ id: "plan" },
			{ id: "bypass", fullAccess: true },
		],
		defaultModeId: "accept-edits",
	},
};

const claudeNative: SubagentProviderDescriptor = {
	id: "claude-native",
	harness: "claude-worker",
	state: "ready",
	startModes: {
		modes: [
			{ id: "plan" },
			{ id: "onRequest" },
			{ id: "bypassPermissions", fullAccess: true },
		],
		defaultModeId: "bypassPermissions",
	},
};

function childMode(
	overrides: Partial<Parameters<typeof resolveChildMode>[0]> = {},
) {
	return resolveChildMode({
		presetId: "devin",
		harness: "devin-acp",
		agentLabel: "Devin",
		requestedMode: undefined,
		parentRank: 1,
		providers: [devin, claudeNative],
		...overrides,
	});
}

describe("resolveChildMode with injected descriptors", () => {
	test("native permission settings classify deterministically", () => {
		expect(classifyMode("plan")).toBe(0);
		expect(classifyMode("read-only")).toBe(0);
		expect(classifyMode("ask")).toBe(1);
		expect(classifyMode("onRequest")).toBe(1);
		expect(classifyMode("on-request")).toBe(1);
		expect(classifyMode("on_request")).toBe(1);
		expect(classifyMode("bypass")).toBe(3);
		expect(classifyMode("turbo")).toBeNull();
		expect(classifyMode("yolo")).toBeNull();
	});

	test("Devin ask and plan bound the child by the parent", () => {
		expect(childMode()).toBe("ask");
		expect(childMode({ requestedMode: "plan" })).toBe("plan");
		expect(() => childMode({ requestedMode: "smart" })).toThrow(
			expect.objectContaining({ code: "FORBIDDEN" }),
		);
		expect(childMode({ parentRank: 0 })).toBe("plan");
		expect(() => childMode({ parentRank: 0, requestedMode: "ask" })).toThrow(
			expect.objectContaining({ code: "FORBIDDEN" }),
		);
		expect(childMode({ parentRank: 3, requestedMode: "bypass" })).toBe(
			"bypass",
		);
		// Cross-provider: the declared default wins within the ceiling,
		// otherwise the closest mode at or below the parent.
		expect(childMode({ parentRank: 3 })).toBe("accept-edits");
		expect(childMode({ parentRank: 2 })).toBe("accept-edits");
		// Same-provider: the parent's exact confirmed mode is inherited.
		expect(
			childMode({
				parentRank: 3,
				parentModeId: "bypass",
				parentPresetId: "devin",
				parentHarness: "devin-acp",
			}),
		).toBe("bypass");
		expect(
			childMode({
				parentRank: 1,
				parentModeId: "ask",
				parentPresetId: "devin",
				parentHarness: "devin-acp",
			}),
		).toBe("ask");
	});

	test("Muse inherits onRequest from a same-provider parent; cross-provider prefers the declared default", () => {
		const base = {
			presetId: "claude-native",
			harness: "claude-worker",
			agentLabel: "Muse",
		};
		expect(childMode({ ...base, parentRank: 3 })).toBe("bypassPermissions");
		expect(
			childMode({
				...base,
				parentRank: 1,
				parentModeId: "onRequest",
				parentPresetId: "claude-native",
				parentHarness: "claude-worker",
			}),
		).toBe("onRequest");
		expect(
			childMode({
				...base,
				parentRank: 3,
				parentModeId: "onRequest",
				parentPresetId: "claude-native",
				parentHarness: "claude-worker",
			}),
		).toBe("onRequest");
		expect(childMode({ ...base, requestedMode: "onRequest" })).toBe(
			"onRequest",
		);
		expect(childMode({ ...base, parentRank: 0 })).toBe("plan");
	});

	test("an unknown dynamic mode proves nothing and cannot be used", () => {
		const turbo: SubagentProviderDescriptor = {
			id: "turbo-agent",
			harness: "turbo-acp",
			state: "ready",
			startModes: {
				modes: [{ id: "turbo" }, { id: "ask" }],
				defaultModeId: "turbo",
			},
		};
		const base = {
			presetId: "turbo-agent",
			harness: "turbo-acp",
			agentLabel: "Turbo",
			providers: [turbo],
			parentRank: 3 as const,
		};
		expect(childMode({ ...base, requestedMode: undefined })).toBe("ask");
		expect(() => childMode({ ...base, requestedMode: "turbo" })).toThrow(
			expect.objectContaining({ code: "BAD_REQUEST" }),
		);
		const onlyUnknown: SubagentProviderDescriptor = {
			...turbo,
			startModes: { modes: [{ id: "turbo" }], defaultModeId: "turbo" },
		};
		expect(() =>
			childMode({
				...base,
				providers: [onlyUnknown],
				requestedMode: undefined,
			}),
		).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
	});

	test("a ready descriptor replaces the built-in list and may fail closed", () => {
		const modeless: SubagentProviderDescriptor = {
			id: "claude",
			harness: "claude-acp",
			state: "ready",
		};
		expect(() =>
			childMode({
				presetId: "claude",
				harness: "claude-acp",
				agentLabel: "Muse",
				providers: [modeless],
			}),
		).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
		expect(
			childMode({
				presetId: "claude",
				harness: "claude-acp",
				agentLabel: "Muse",
				providers: [modeless],
				parentRank: 3,
			}),
		).toBeUndefined();
		const disabled: SubagentProviderDescriptor = {
			...modeless,
			state: "disabled",
		};
		expect(
			childMode({
				presetId: "claude",
				harness: "claude-acp",
				agentLabel: "Muse",
				providers: [disabled],
			}),
		).toBe("default");
	});

	test("declared levels classify custom names, but cannot downgrade known ones", () => {
		expect(modeRank({ id: "collaborate", permissionLevel: "ask" })).toBe(1);
		expect(modeRank({ id: "review", permissionLevel: "read-only" })).toBe(0);
		expect(modeRank({ id: "collaborate" })).toBeNull();
		expect(
			modeRank({ id: "bypassPermissions", permissionLevel: "read-only" }),
		).toBe(3);
		expect(modeRank({ id: "auto", permissionLevel: "ask" })).toBe(2);
		expect(modeRank({ id: "plan", permissionLevel: "full" })).toBe(3);
		expect(
			modeRank({
				id: "review",
				fullAccess: true,
				permissionLevel: "read-only",
			}),
		).toBe(3);
		expect(
			modeRank({
				id: "review",
				permissionLevel: "super" as never,
			}),
		).toBeNull();
	});

	test("example.studio custom modes work through their declared levels", () => {
		const example: SubagentProviderDescriptor = {
			id: "example.studio",
			harness: "example-studio",
			state: "ready",
			startModes: {
				modes: [
					{ id: "collaborate", permissionLevel: "ask" },
					{ id: "review", permissionLevel: "read-only" },
				],
				defaultModeId: "collaborate",
			},
		};
		const base = {
			presetId: "example.studio",
			harness: "example-studio",
			agentLabel: "Example Studio",
			providers: [example],
		};
		expect(
			childMode({ ...base, parentRank: 1, requestedMode: undefined }),
		).toBe("collaborate");
		expect(
			childMode({ ...base, parentRank: 0, requestedMode: undefined }),
		).toBe("review");
		expect(childMode({ ...base, parentRank: 0, requestedMode: "review" })).toBe(
			"review",
		);
		expect(() =>
			childMode({ ...base, parentRank: 0, requestedMode: "collaborate" }),
		).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
		const unclassified: SubagentProviderDescriptor = {
			...example,
			startModes: {
				modes: [{ id: "collaborate" }, { id: "review" }],
				defaultModeId: "collaborate",
			},
		};
		expect(() =>
			childMode({
				...base,
				providers: [unclassified],
				parentRank: 3,
				requestedMode: undefined,
			}),
		).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
	});

	test("providers with no start modes run at their own default only for a full-access parent with no ask (OpenCode, Pi)", () => {
		for (const presetId of ["opencode", "pi"]) {
			const base = {
				presetId,
				harness: `${presetId}-acp`,
				agentLabel: presetId,
				providers: [] as SubagentProviderDescriptor[],
			};
			expect(childMode({ ...base, parentRank: 3 })).toBeUndefined();
			expect(() => childMode({ ...base, parentRank: 2 })).toThrow(
				expect.objectContaining({ code: "FORBIDDEN" }),
			);
			expect(() =>
				childMode({ ...base, parentRank: 3, requestedMode: "plan" }),
			).toThrow(expect.objectContaining({ code: "BAD_REQUEST" }));
		}
		expect(() =>
			childMode({
				presetId: "no-such-preset",
				harness: "no-such-acp",
				agentLabel: "Nope",
				providers: [],
				parentRank: 3,
			}),
		).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
	});
});

describe("requireChildWithinParentCeiling follow-ups", () => {
	type StubState = {
		modeId?: string;
		status?: string;
		modeUnconfirmed?: boolean;
	};

	function stubChat(
		live: Record<string, StubState>,
		rows: Record<string, { harness: string; agentConfigId: string | null }>,
	) {
		return {
			live: {
				get: (id: string) =>
					live[id] ? { state: { status: "idle", ...live[id] } } : null,
			},
			sessions: { get: (id: string) => rows[id] ?? null },
		} as never;
	}

	const rows = {
		parent: { harness: "claude-acp", agentConfigId: null },
		child: { harness: "opencode-acp", agentConfigId: null },
	};
	const db = {} as never;

	test("a modeless child follows up under a full-access parent only", () => {
		const full = stubChat(
			{ parent: { modeId: "bypassPermissions" }, child: {} },
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(db, full, "parent", "child", []),
		).not.toThrow();
		const constrained = stubChat(
			{ parent: { modeId: "default" }, child: {} },
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(
				db,
				constrained,
				"parent",
				"child",
				[],
			),
		).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
	});

	test("an unconfirmed parent mode proves no ceiling, even at full access", () => {
		const pending = stubChat(
			{
				parent: { modeId: "bypassPermissions", modeUnconfirmed: true },
				child: {},
			},
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(db, pending, "parent", "child", []),
		).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
	});

	test("a native label on a modeless provider is never ranked for parent or child", () => {
		const rowsWithParent = {
			...rows,
			modelessParent: { harness: "opencode-acp", agentConfigId: null },
		};
		const labelled = stubChat(
			{
				parent: { modeId: "default" },
				child: { modeId: "plan" },
			},
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(db, labelled, "parent", "child", []),
		).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
		const full = stubChat(
			{
				parent: { modeId: "bypassPermissions" },
				child: { modeId: "plan" },
			},
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(db, full, "parent", "child", []),
		).not.toThrow();
		const labelledParent = stubChat(
			{
				modelessParent: { modeId: "never" },
				child: {},
			},
			rowsWithParent,
		);
		expect(() =>
			requireChildWithinParentCeiling(
				db,
				labelledParent,
				"modelessParent",
				"child",
				[],
			),
		).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
	});

	test("an opaque native mode on a modeless provider follows up only under full access and only once started", () => {
		const full = stubChat(
			{
				parent: { modeId: "bypassPermissions" },
				child: { modeId: "build" },
			},
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(db, full, "parent", "child", []),
		).not.toThrow();
		const constrained = stubChat(
			{ parent: { modeId: "default" }, child: { modeId: "build" } },
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(
				db,
				constrained,
				"parent",
				"child",
				[],
			),
		).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
		const unconfirmed = stubChat(
			{
				parent: { modeId: "bypassPermissions" },
				child: { modeId: "build", modeUnconfirmed: true },
			},
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(
				db,
				unconfirmed,
				"parent",
				"child",
				[],
			),
		).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
		const starting = stubChat(
			{
				parent: { modeId: "bypassPermissions" },
				child: { modeId: "build", status: "starting" },
			},
			rows,
		);
		expect(() =>
			requireChildWithinParentCeiling(db, starting, "parent", "child", []),
		).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
	});
});
