import { expect, test } from "bun:test";
import type {
	ApprovalRequest,
	Decision,
} from "../../../packages/chat/src/protocol";
import type { AdapterEvent } from "../../../packages/chat-runtime/src/harness/types";
import { MuseApprovals } from "./approvals";

function setup() {
	const calls: { method: string; params: Record<string, unknown> }[] = [];
	const events: AdapterEvent[] = [];
	const approvals = new MuseApprovals(
		async (method, params) => {
			calls.push({ method, params });
			return {};
		},
		(event) => events.push(event),
	);
	return { approvals, calls, events };
}

function items(events: AdapterEvent[]): ApprovalRequest[] {
	return events.flatMap((event) =>
		event.kind === "item" && event.item.kind === "approval_request"
			? [event.item as ApprovalRequest]
			: [],
	);
}

function shellRequested(sourceIndex = 0) {
	return {
		approvalId: "a1",
		itemId: "item-1",
		toolName: "shell",
		rawArgs: "{}",
		currentRequirementId: { approvalId: "a1", sourceIndex },
		availableChoices: [
			{
				choiceId: "allow-once",
				decision: "approved",
				label: "Allow once",
				scope: "once",
			},
			{
				choiceId: "allow-session",
				decision: "approvedForSession",
				label: "Allow for session",
				scope: "session",
			},
			{
				choiceId: "deny-once",
				decision: "denied",
				label: "Deny",
				scope: "once",
			},
			{
				choiceId: "abort-once",
				decision: "abort",
				label: "Stop",
				scope: "once",
			},
		],
		subject: {
			kind: "shell",
			command: "git status && rm file",
			stages: [
				{
					position: 1,
					totalStages: 2,
					argv: ["git", "status"],
					requirementId: { approvalId: "a1", sourceIndex: 0 },
					resolution: { kind: "unresolved" },
				},
				{
					position: 2,
					totalStages: 2,
					argv: ["rm", "file"],
					requirementId: { approvalId: "a1", sourceIndex: 1 },
					resolution: { kind: "unresolved" },
				},
			],
		},
	};
}

function userInputRequested() {
	return {
		userInputId: "u1",
		itemId: "item-9",
		toolName: "ask",
		questions: [
			{
				id: "q1",
				header: "Food",
				question: "What food?",
				options: [
					{ label: "Thai", description: "Spicy" },
					{ label: "Italian" },
				],
				selection: { mode: "single" },
			},
			{
				id: "q2",
				header: "Extras",
				question: "Which extras?",
				options: [{ label: "A" }, { label: "B" }, { label: "C" }],
				selection: { mode: "multiple", minSelections: 1, maxSelections: 2 },
			},
		],
	};
}

test("staged approval: requested, updated and resolved keep one pending item", async () => {
	const { approvals, calls, events } = setup();
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	expect(calls).toEqual([]);
	const [first] = items(events);
	expect(first).toMatchObject({
		id: "a1",
		targetItemId: "item-1",
		title: "Run command: stage 1 of 2",
		status: "pending",
	});
	expect(first?.detail).toEqual([
		{ type: "terminal", command: "git status", output: "" },
		{ type: "text", text: "git status && rm file" },
	]);
	expect(first?.options).toEqual([
		{ optionId: "allow-once", label: "Allow once", kind: "allow_once" },
		{
			optionId: "allow-session",
			label: "Allow for session",
			kind: "allow_always",
		},
		{ optionId: "deny-once", label: "Deny", kind: "reject_once" },
		{ optionId: "abort-once", label: "Stop", kind: "reject_once" },
	]);

	await approvals.respond("a1", { type: "accept" });
	expect(calls).toEqual([
		{
			method: "approval/decide",
			params: {
				approvalId: "a1",
				choiceId: "allow-once",
				requirementId: { approvalId: "a1", sourceIndex: 0 },
			},
		},
	]);
	expect(items(events)).toHaveLength(1);

	approvals.handle(
		"approval/updated",
		{
			approvalId: "a1",
			availableChoices: shellRequested(1).availableChoices,
			currentRequirementId: { approvalId: "a1", sourceIndex: 1 },
			change: { kind: "stageResolved" },
			subject: shellRequested(1).subject,
		},
		"turn-1",
	);
	const [, second] = items(events);
	expect(second?.id).toBe("a1");
	expect(second?.startedAtMs).toBe(first?.startedAtMs);
	expect(second).toMatchObject({
		title: "Run command: stage 2 of 2",
		status: "pending",
	});
	expect(second?.detail?.[0]).toEqual({
		type: "terminal",
		command: "rm file",
		output: "",
	});

	await approvals.respond("a1", { type: "accept" });
	expect(calls[1]?.params.requirementId).toEqual({
		approvalId: "a1",
		sourceIndex: 1,
	});

	approvals.handle(
		"approval/resolved",
		{ approvalId: "a1", decision: "approved", policyResult: "allow" },
		"turn-1",
	);
	const [, , resolved] = items(events);
	expect(resolved).toMatchObject({
		id: "a1",
		status: "answered",
		decision: { type: "accept" },
	});
	expect(resolved?.completedAtMs).toBeTypeOf("number");

	await approvals.respond("a1", { type: "accept" });
	expect(calls).toHaveLength(2);
});

test("approval decisions pick only the offered scope and never grant on show", async () => {
	const cases: [Decision, string][] = [
		[{ type: "accept_for_session" }, "allow-session"],
		[{ type: "decline" }, "deny-once"],
		[{ type: "cancel" }, "abort-once"],
		[{ type: "option", optionId: "allow-session" }, "allow-session"],
	];
	for (const [decision, choiceId] of cases) {
		const { approvals, calls } = setup();
		approvals.handle("approval/requested", shellRequested(), "turn-1");
		expect(calls).toEqual([]);
		await approvals.respond("a1", decision);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.params.choiceId).toBe(choiceId);
	}
});

test("approval respond fails closed for unknown ids, options and form decisions", async () => {
	const { approvals, calls, events } = setup();
	await approvals.respond("missing", { type: "accept" });
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	await expect(
		approvals.respond("a1", { type: "option", optionId: "invented" }),
	).rejects.toThrow("available approval actions");
	await expect(
		approvals.respond("a1", { type: "form", values: {} }),
	).rejects.toThrow("available approval actions");
	expect(calls).toEqual([]);
	expect(items(events)).toHaveLength(1);
	await approvals.respond("a1", { type: "accept" });
	expect(calls).toHaveLength(1);
});

test("accept does not widen to a session grant when no once choice is offered", async () => {
	const { approvals, calls } = setup();
	const request = shellRequested();
	request.availableChoices = request.availableChoices.filter(
		(choice) => choice.choiceId !== "allow-once",
	);
	approvals.handle("approval/requested", request, "turn-1");
	await expect(approvals.respond("a1", { type: "accept" })).rejects.toThrow(
		"available approval actions",
	);
	expect(calls).toEqual([]);
});

test("session approval never picks a persistent grant choice", async () => {
	const { approvals, calls } = setup();
	const request = shellRequested();
	request.availableChoices = [
		{
			choiceId: "allow-persistent",
			decision: "approvedPolicyAmendment",
			label: "Allow always",
			scope: "localPersistent",
		},
		{
			choiceId: "deny-once",
			decision: "denied",
			label: "Deny",
			scope: "once",
		},
	];
	approvals.handle("approval/requested", request, "turn-1");
	await expect(
		approvals.respond("a1", { type: "accept_for_session" }),
	).rejects.toThrow("available approval actions");
	await expect(approvals.respond("a1", { type: "accept" })).rejects.toThrow(
		"available approval actions",
	);
	expect(calls).toEqual([]);
	await approvals.respond("a1", {
		type: "option",
		optionId: "allow-persistent",
	});
	expect(calls[0]?.params.choiceId).toBe("allow-persistent");
});

test("duplicate server request and notification emit one pending item", async () => {
	const { approvals, events } = setup();
	approvals.handle("approval/request", shellRequested(), "turn-1");
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	approvals.handle("userInput/request", userInputRequested(), "turn-2");
	approvals.handle("userInput/requested", userInputRequested(), "turn-2");
	expect(items(events).map((item) => item.id)).toEqual(["a1", "u1"]);
	approvals.handle("approval/requested", shellRequested(1), "turn-1");
	expect(items(events)).toHaveLength(3);
});

test("stale or malformed approval updates keep the current stage", async () => {
	const { approvals, calls, events } = setup();
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	approvals.handle(
		"approval/updated",
		{
			approvalId: "a1",
			availableChoices: shellRequested(1).availableChoices,
			currentRequirementId: { approvalId: "a1", sourceIndex: 1 },
			change: { kind: "stageResolved" },
			subject: shellRequested(1).subject,
		},
		"turn-1",
	);
	expect(items(events)).toHaveLength(2);
	approvals.handle(
		"approval/updated",
		{
			approvalId: "a1",
			availableChoices: shellRequested().availableChoices,
			currentRequirementId: { approvalId: "a1", sourceIndex: 0 },
			change: { kind: "stageResolved" },
			subject: shellRequested().subject,
		},
		"turn-1",
	);
	approvals.handle(
		"approval/updated",
		{ approvalId: "a1", availableChoices: [], subject: { kind: "shell" } },
		"turn-1",
	);
	approvals.handle(
		"approval/updated",
		{
			approvalId: "a1",
			availableChoices: shellRequested(1).availableChoices,
			currentRequirementId: { approvalId: "a1", sourceIndex: 1 },
			change: { kind: "stageResolved" },
			subject: shellRequested(1).subject,
		},
		"turn-1",
	);
	expect(items(events)).toHaveLength(2);
	await expect(
		approvals.respond("a1", { type: "option", optionId: "invented" }),
	).rejects.toThrow("available approval actions");
	await approvals.respond("a1", { type: "accept" });
	expect(calls[0]?.params.requirementId).toEqual({
		approvalId: "a1",
		sourceIndex: 1,
	});
});

test("malformed, unknown and unrelated notifications emit nothing", () => {
	const { approvals, events } = setup();
	approvals.handle("approval/requested", { approvalId: "a1" }, "turn-1");
	approvals.handle(
		"approval/updated",
		{ approvalId: "ghost", availableChoices: [], subject: { kind: "shell" } },
		"turn-1",
	);
	approvals.handle(
		"approval/resolved",
		{ approvalId: "ghost", decision: "approved", policyResult: "allow" },
		"turn-1",
	);
	approvals.handle(
		"userInput/settled",
		{ userInputId: "ghost", outcome: "answered", answers: [] },
		"turn-1",
	);
	approvals.handle("turn/started", { turnId: "turn-1" }, "turn-1");
	expect(events).toEqual([]);
});

test("resolved decisions map to native decisions", () => {
	const cases: [string, string, Decision][] = [
		["approvedForSession", "allow", { type: "accept_for_session" }],
		["approvedPolicyAmendment", "allow", { type: "accept" }],
		["denied", "deny", { type: "decline" }],
		["timedOut", "deny", { type: "decline" }],
		["abort", "deny", { type: "cancel" }],
	];
	for (const [decision, policyResult, expected] of cases) {
		const { approvals, events } = setup();
		approvals.handle("approval/requested", shellRequested(), "turn-1");
		approvals.handle(
			"approval/resolved",
			{ approvalId: "a1", decision, policyResult },
			"turn-1",
		);
		expect(items(events)[1]?.decision).toEqual(expected);
	}
});

test("user input becomes a form and form decisions become MSP answers", async () => {
	const { approvals, calls, events } = setup();
	approvals.handle("userInput/requested", userInputRequested(), "turn-2");
	expect(calls).toEqual([]);
	const [item] = items(events);
	expect(item).toMatchObject({
		id: "u1",
		targetItemId: "item-9",
		status: "pending",
	});
	expect(item?.form?.message).toBe("Please answer the following questions.");
	expect(item?.form?.fields.map((field) => field.id)).toEqual([
		"q1",
		"q1_other",
		"q2",
		"q2_other",
	]);
	expect(item?.form?.fields[0]).toMatchObject({
		title: "Food",
		description: "What food?",
		input: "single",
		options: [
			{ value: "Thai", label: "Thai", description: "Spicy" },
			{ value: "Italian", label: "Italian" },
		],
	});
	expect(item?.form?.fields[2]).toMatchObject({ input: "multi" });

	await approvals.respond("u1", {
		type: "form",
		values: { q1: "Thai", q1_other: "not too spicy", q2: ["A", "B"] },
	});
	expect(calls).toEqual([
		{
			method: "userInput/answer",
			params: {
				userInputId: "u1",
				answers: [
					{ questionId: "q1", selectedLabel: "Thai", note: "not too spicy" },
					{ questionId: "q2", selectedLabels: ["A", "B"] },
				],
			},
		},
	]);

	approvals.handle(
		"userInput/settled",
		{
			userInputId: "u1",
			outcome: "answered",
			answers: [
				{ questionId: "q1", selectedLabel: "Thai", note: "not too spicy" },
				{ questionId: "q2", selectedLabels: ["A", "B"] },
			],
		},
		"turn-2",
	);
	expect(items(events)[1]).toMatchObject({
		id: "u1",
		status: "answered",
		decision: {
			type: "form",
			values: { q1: "Thai", q1_other: "not too spicy", q2: ["A", "B"] },
		},
	});
});

test("user input free text, cancel and invalid answers", async () => {
	const free = setup();
	free.approvals.handle("userInput/requested", userInputRequested(), "turn-2");
	await free.approvals.respond("u1", {
		type: "form",
		values: { q1_other: "Surprise me", q2_other: "Anything" },
	});
	expect(free.calls[0]?.params.answers).toEqual([
		{ questionId: "q1", freeText: "Surprise me" },
		{ questionId: "q2", freeText: "Anything" },
	]);

	const invalid = setup();
	invalid.approvals.handle(
		"userInput/requested",
		userInputRequested(),
		"turn-2",
	);
	await expect(
		invalid.approvals.respond("u1", {
			type: "form",
			values: { q1: "Unknown", q2: ["A"] },
		}),
	).rejects.toThrow("Answer every question");
	await expect(
		invalid.approvals.respond("u1", {
			type: "form",
			values: { q1: "Thai" },
		}),
	).rejects.toThrow("Answer every question");
	await expect(
		invalid.approvals.respond("u1", {
			type: "form",
			values: { q1: "Thai", q2: ["A", "B", "C"] },
		}),
	).rejects.toThrow("Answer every question");
	await expect(
		invalid.approvals.respond("u1", { type: "accept" }),
	).rejects.toThrow("Answer the questions");
	expect(invalid.calls).toEqual([]);
	await invalid.approvals.respond("u1", {
		type: "form",
		values: { q1: "Thai", q2: ["A"] },
	});
	expect(invalid.calls).toHaveLength(1);

	const cancelled = setup();
	cancelled.approvals.handle(
		"userInput/requested",
		userInputRequested(),
		"turn-2",
	);
	await cancelled.approvals.respond("u1", { type: "cancel" });
	expect(cancelled.calls).toEqual([
		{ method: "userInput/cancel", params: { userInputId: "u1" } },
	]);
	cancelled.approvals.handle(
		"userInput/settled",
		{ userInputId: "u1", outcome: "cancelled", answers: [] },
		"turn-2",
	);
	expect(items(cancelled.events)[1]).toMatchObject({
		status: "answered",
		decision: { type: "cancel" },
	});
});

test("clear emits stale for unresolved approvals before clearing", async () => {
	const { approvals, calls, events } = setup();
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	approvals.handle("userInput/requested", userInputRequested(), "turn-2");
	approvals.clear();
	const cleared = items(events).slice(2);
	expect(cleared.map((item) => [item.id, item.status])).toEqual([
		["a1", "stale"],
		["u1", "stale"],
	]);
	expect(cleared[0]?.decision).toBeUndefined();
	await approvals.respond("a1", { type: "accept" });
	await approvals.respond("u1", { type: "cancel" });
	expect(calls).toEqual([]);
	approvals.clear();
	expect(items(events)).toHaveLength(4);
});

test("user input timed out settles as stale and clear drops pending state", async () => {
	const { approvals, calls, events } = setup();
	approvals.handle("userInput/requested", userInputRequested(), "turn-2");
	approvals.handle(
		"userInput/settled",
		{ userInputId: "u1", outcome: "timedOut", answers: [] },
		"turn-2",
	);
	expect(items(events)[1]).toMatchObject({ id: "u1", status: "stale" });
	expect(items(events)[1]?.decision).toBeUndefined();

	approvals.handle("approval/requested", shellRequested(), "turn-1");
	approvals.clear();
	await approvals.respond("a1", { type: "accept" });
	expect(calls).toEqual([]);
});

test("a settled approval is not re-opened by a stale request replay", () => {
	const { approvals, events } = setup();
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	approvals.handle(
		"approval/resolved",
		{ approvalId: "a1", decision: "approved", policyResult: "allow" },
		"turn-1",
	);
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	expect(items(events).map((item) => item.status)).toEqual([
		"pending",
		"answered",
	]);
	approvals.clear();
	approvals.handle("approval/requested", shellRequested(), "turn-1");
	expect(items(events).map((item) => item.status)).toEqual([
		"pending",
		"answered",
		"pending",
	]);
});
