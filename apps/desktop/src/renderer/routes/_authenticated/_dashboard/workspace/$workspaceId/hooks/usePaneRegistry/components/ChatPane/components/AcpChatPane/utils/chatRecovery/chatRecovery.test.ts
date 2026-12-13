import { expect, test } from "bun:test";
import { chatRecovery } from "./chatRecovery";

test("an unbound journal cannot recover through a stale pane ID", () => {
	expect(
		chatRecovery(
			{ session: { harnessSessionId: null }, recovery: "resend" },
			"stale",
		),
	).toEqual({
		nativeId: undefined,
		automatic: false,
		needsConsent: true,
	});
	expect(
		chatRecovery({ session: { harnessSessionId: null } }, "stale").automatic,
	).toBe(false);
});

test("only a native session without outstanding recovery can resume automatically", () => {
	const session = { harnessSessionId: "native" };
	expect(chatRecovery({ session }, "stale")).toEqual({
		nativeId: "native",
		automatic: true,
		needsConsent: false,
	});
	expect(chatRecovery({ session, recovery: "resume" }).automatic).toBe(false);
	expect(chatRecovery({ session, recovery: "resend" })).toMatchObject({
		automatic: false,
		needsConsent: true,
	});
});
