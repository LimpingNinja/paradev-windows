import { appendFileSync } from "node:fs";
import { join } from "node:path";
import {
	type ApprovalRequestItem,
	agentMessage,
	EventQueue,
	itemEvent,
	promptText,
	serveProvider,
	sessionEvent,
	turnEvent,
} from "../../sdk/src";

serveProvider({
	createAdapter(ctx) {
		const events = new EventQueue();
		const profile = ctx.env.FIXTURE_PROFILE;
		if (profile !== "parent" && profile !== "child")
			throw new Error("Worker did not receive the selected profile");
		const servers = ctx.pluginMcpServers();
		const approval: ApprovalRequestItem = {
			id: "approval",
			kind: "approval_request",
			targetItemId: null,
			title: "Continue the parent turn?",
			startedAtMs: 1,
			status: "pending",
		};
		let mode: string | undefined;
		let count = 0;
		let turnId = "";
		function finish(status: "completed" | "interrupted") {
			events.push(
				turnEvent({
					id: turnId,
					status,
					startedAtMs: count,
					completedAtMs: count + 1,
				}),
			);
			events.push(sessionEvent({ status: "idle" }));
		}
		return {
			start({ modeId }) {
				mode = modeId;
				events.push(
					sessionEvent({
						status: "idle",
						harnessSessionId: crypto.randomUUID(),
						modeId,
					}),
				);
				return events.iterable();
			},
			prompt(content) {
				const text = promptText(content);
				appendFileSync(
					join(ctx.cwd, "inputs.jsonl"),
					`${JSON.stringify({
						profile,
						text,
						mode,
						servers: servers.map((s) => s.name),
					})}\n`,
				);
				turnId = `${profile}-${++count}`;
				events.push(
					turnEvent({ id: turnId, status: "running", startedAtMs: count }),
				);
				if (profile === "parent" && text.startsWith("delegate ")) {
					events.push(
						itemEvent(turnId, {
							id: "delegate",
							kind: "tool_call",
							toolKind: "other",
							toolName: "subagents_create",
							title: "Delegate",
							status: "running",
							content: [],
							startedAtMs: count,
							rawInput: {
								servers,
								args: {
									agent: text.slice("delegate ".length),
									title: "Report",
									prompt: "first",
									commandId: crypto.randomUUID(),
								},
							},
						}),
					);
					events.push(itemEvent(turnId, approval));
					events.push(sessionEvent({ status: "awaiting_input" }));
					return;
				}
				if (text === "hold") return;
				events.push(
					agentMessage({
						id: `reply-${count}`,
						turnId,
						startedAtMs: count,
						text: `received ${text}`,
					}),
				);
				finish("completed");
			},
			respondToApproval(id, decision) {
				if (id !== approval.id || decision.type !== "accept")
					throw new Error("Unexpected approval");
				events.push(
					itemEvent(turnId, { ...approval, status: "answered", decision }),
				);
				finish("completed");
			},
			cancelTurn() {
				finish("interrupted");
			},
			async setMode() {
				return false;
			},
			async dispose() {
				events.close();
			},
		};
	},
});
