import { describe, expect, test } from "bun:test";
import {
	classifyMode,
	modeRank,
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
		expect(childMode({ parentRank: 3 })).toBe("ask");
	});

	test("Muse onRequest is the ask level, never the provider default", () => {
		const base = {
			presetId: "claude-native",
			harness: "claude-worker",
			agentLabel: "Muse",
		};
		expect(childMode({ ...base, parentRank: 3 })).toBe("onRequest");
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
		).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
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

	test("no descriptor and no classified list stays closed (OpenCode, Pi)", () => {
		for (const presetId of ["opencode", "pi"]) {
			expect(() =>
				childMode({
					presetId,
					harness: `${presetId}-acp`,
					agentLabel: presetId,
					providers: [],
					parentRank: 3,
				}),
			).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
		}
	});
});
