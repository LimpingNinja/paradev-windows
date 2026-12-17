import type {
	ApprovalRequest,
	Decision,
	FormField,
} from "../../../packages/chat/src/protocol";
import type { AdapterEvent } from "../../../packages/chat-runtime/src/harness/types";

type Command = (
	method: string,
	params: Record<string, unknown>,
) => Promise<unknown>;
type Emit = (event: AdapterEvent) => void;

type Requirement = { approvalId: string; sourceIndex: number };

type Choice = {
	choiceId: string;
	decision: string;
	label: string;
	scope: string;
};

type Stage = {
	position: number;
	totalStages: number;
	argv: string[];
	sourceIndex: number;
};

type Subject = {
	kind: string;
	command?: string;
	path?: string;
	host?: string;
	port?: number;
	protocol?: string;
	access?: string;
	target?: string;
	toolName?: string;
	stages: Stage[];
};

type Question = {
	id: string;
	header: string;
	question: string;
	options: { label: string; description?: string }[];
	mode: "single" | "multiple";
	minSelections?: number;
	maxSelections?: number;
};

type ApprovalPending = {
	type: "approval";
	item: ApprovalRequest;
	turnId: string;
	toolName: string;
	rawArgs?: string;
	requirement: Requirement;
	choices: Choice[];
	key: string;
};

type UserInputPending = {
	type: "userInput";
	item: ApprovalRequest;
	turnId: string;
	questions: Question[];
	key: string;
};

type Pending = ApprovalPending | UserInputPending;

const APPROVED = new Set([
	"approved",
	"approvedForSession",
	"approvedPolicyAmendment",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseRequirement(value: unknown): Requirement | null {
	if (!isRecord(value)) return null;
	const approvalId = text(value.approvalId);
	if (!approvalId) return null;
	const sourceIndex =
		typeof value.sourceIndex === "number" && Number.isFinite(value.sourceIndex)
			? value.sourceIndex
			: 0;
	return { approvalId, sourceIndex };
}

function parseChoices(value: unknown): Choice[] {
	if (!Array.isArray(value)) return [];
	const choices: Choice[] = [];
	for (const entry of value) {
		if (!isRecord(entry)) continue;
		const choiceId = text(entry.choiceId);
		const decision = text(entry.decision);
		if (!choiceId || !decision) continue;
		choices.push({
			choiceId,
			decision,
			label: text(entry.label) ?? choiceId,
			scope: text(entry.scope) ?? "once",
		});
	}
	return choices;
}

function parseSubject(value: unknown): Subject {
	if (!isRecord(value)) return { kind: "unknown", stages: [] };
	const stages: Stage[] = [];
	if (Array.isArray(value.stages)) {
		for (const entry of value.stages) {
			if (!isRecord(entry)) continue;
			const requirement = isRecord(entry.requirementId)
				? parseRequirement(entry.requirementId)
				: null;
			stages.push({
				position:
					typeof entry.position === "number"
						? entry.position
						: stages.length + 1,
				totalStages:
					typeof entry.totalStages === "number"
						? entry.totalStages
						: value.stages.length,
				argv: Array.isArray(entry.argv)
					? entry.argv.filter(
							(word): word is string => typeof word === "string",
						)
					: [],
				sourceIndex: requirement?.sourceIndex ?? stages.length,
			});
		}
	}
	return {
		kind: text(value.kind) ?? "unknown",
		command: text(value.command),
		path: text(value.path),
		host: text(value.host),
		port: typeof value.port === "number" ? value.port : undefined,
		protocol: text(value.protocol),
		access: text(value.access),
		target: text(value.target),
		toolName: text(value.toolName),
		stages,
	};
}

function parseQuestions(value: unknown): Question[] {
	if (!Array.isArray(value)) return [];
	const questions: Question[] = [];
	for (const entry of value) {
		if (!isRecord(entry)) continue;
		const id = text(entry.id);
		const question = text(entry.question);
		if (!id || !question || !Array.isArray(entry.options)) continue;
		const options: Question["options"] = [];
		for (const option of entry.options) {
			if (!isRecord(option)) continue;
			const label = text(option.label);
			if (!label) continue;
			const description = text(option.description);
			options.push({ label, ...(description ? { description } : {}) });
		}
		if (options.length === 0) continue;
		const selection = isRecord(entry.selection) ? entry.selection : {};
		questions.push({
			id,
			header: text(entry.header) ?? "",
			question,
			options,
			mode: selection.mode === "multiple" ? "multiple" : "single",
			minSelections:
				typeof selection.minSelections === "number"
					? selection.minSelections
					: undefined,
			maxSelections:
				typeof selection.maxSelections === "number"
					? selection.maxSelections
					: undefined,
		});
	}
	return questions;
}

type OptionKind =
	| "allow_once"
	| "allow_always"
	| "reject_once"
	| "reject_always";

function optionKind(choice: Choice): OptionKind | undefined {
	const approved = APPROVED.has(choice.decision);
	switch (choice.scope) {
		case "once":
			return approved ? "allow_once" : "reject_once";
		case "session":
		case "localPersistent":
			return approved ? "allow_always" : "reject_always";
		default:
			return undefined;
	}
}

function toOptions(choices: Choice[]) {
	return choices.map((choice) => {
		const kind = optionKind(choice);
		return {
			optionId: choice.choiceId,
			label: choice.label,
			...(kind ? { kind } : {}),
		};
	});
}

function approvalKey(
	requirement: Requirement,
	choices: Choice[],
	subject: Subject,
	toolName: string,
	rawArgs?: string,
): string {
	return JSON.stringify([requirement, choices, subject, toolName, rawArgs]);
}

function currentStage(subject: Subject, requirement: Requirement) {
	return subject.stages.find(
		(stage) => stage.sourceIndex === requirement.sourceIndex,
	);
}

function approvalTitle(
	toolName: string,
	subject: Subject,
	requirement: Requirement,
): string {
	const stage = currentStage(subject, requirement);
	switch (subject.kind) {
		case "shell":
			return stage && stage.totalStages > 1
				? `Run command: stage ${stage.position} of ${stage.totalStages}`
				: "Run command";
		case "fileAccess":
			return subject.access === "write" ? "Write file" : "Read file";
		case "network":
			return "Access network";
		case "unixSocket":
			return "Access socket";
		case "process":
			return "Control process";
		case "computerUseTakeover":
			return "Take over computer use";
		default:
			return toolName || subject.toolName || "Allow this tool call?";
	}
}

function approvalDetail(
	subject: Subject,
	requirement: Requirement,
	rawArgs?: string,
): ApprovalRequest["detail"] {
	const stage = currentStage(subject, requirement);
	const detail: NonNullable<ApprovalRequest["detail"]> = [];
	if (subject.kind === "shell") {
		const command = stage ? stage.argv.join(" ") : subject.command;
		if (command) detail.push({ type: "terminal", command, output: "" });
		if (stage && subject.command && subject.command !== command) {
			detail.push({ type: "text", text: subject.command });
		}
		return detail.length > 0 ? detail : undefined;
	}
	const summary =
		subject.path ??
		(subject.host
			? `${subject.protocol ? `${subject.protocol}://` : ""}${subject.host}${subject.port ? `:${subject.port}` : ""}`
			: undefined) ??
		subject.target ??
		subject.command ??
		rawArgs;
	if (summary) detail.push({ type: "text", text: summary });
	if (rawArgs && rawArgs !== summary) {
		detail.push({ type: "text", text: rawArgs });
	}
	return detail.length > 0 ? detail : undefined;
}

function resolvedDecision(
	decision: string | undefined,
	policyResult: string | undefined,
): Decision {
	switch (decision) {
		case "approved":
		case "approvedPolicyAmendment":
			return { type: "accept" };
		case "approvedForSession":
			return { type: "accept_for_session" };
		case "denied":
		case "deniedPolicyAmendment":
		case "timedOut":
			return { type: "decline" };
		case "abort":
			return { type: "cancel" };
		default:
			return policyResult === "allow"
				? { type: "accept" }
				: { type: "decline" };
	}
}

function questionFields(questions: Question[]): FormField[] {
	const single = questions.length === 1;
	return questions.flatMap((question): FormField[] => [
		{
			id: question.id,
			...(question.header ? { title: question.header } : {}),
			...(single ? {} : { description: question.question }),
			input: question.mode === "multiple" ? "multi" : "single",
			required: (question.minSelections ?? 1) !== 0,
			options: question.options.map((option) => ({
				value: option.label,
				label: option.label,
				...(option.description ? { description: option.description } : {}),
			})),
		},
		{
			id: `${question.id}_other`,
			title: "Other",
			description:
				"Type your own answer, or add a note to the option you chose above (optional).",
			input: "text",
		},
	]);
}

export class MuseApprovals {
	private readonly pending = new Map<string, Pending>();
	private readonly settled = new Set<string>();

	constructor(
		private readonly command: Command,
		private readonly emit: Emit,
	) {}

	handle(
		method: string,
		params: Record<string, unknown>,
		turnId: string,
	): void {
		switch (method) {
			case "approval/request":
			case "approval/requested":
				this.approvalRequested(params, turnId);
				break;
			case "approval/updated":
				this.approvalUpdated(params);
				break;
			case "approval/resolved":
				this.approvalResolved(params);
				break;
			case "userInput/request":
			case "userInput/requested":
				this.userInputRequested(params, turnId);
				break;
			case "userInput/settled":
				this.userInputSettled(params);
				break;
			default:
				break;
		}
	}

	async respond(approvalId: string, decision: Decision): Promise<void> {
		const pending = this.pending.get(approvalId);
		if (!pending) return;
		if (pending.type === "approval") {
			const choice = this.pickChoice(pending.choices, decision);
			if (!choice)
				throw new Error("Choose one of Muse's available approval actions");
			await this.command("approval/decide", {
				approvalId,
				choiceId: choice.choiceId,
				requirementId: { ...pending.requirement },
			});
			return;
		}
		if (decision.type === "cancel" || decision.type === "decline") {
			await this.command("userInput/cancel", { userInputId: approvalId });
			return;
		}
		if (decision.type !== "form")
			throw new Error("Answer the questions or cancel the prompt");
		const answers = this.buildAnswers(pending.questions, decision.values);
		if (!answers)
			throw new Error(
				"Answer every question with an offered option or your own text",
			);
		await this.command("userInput/answer", {
			userInputId: approvalId,
			answers,
		});
	}

	clear(): void {
		const pending = [...this.pending.values()];
		this.pending.clear();
		this.settled.clear();
		for (const entry of pending) {
			this.emit({
				kind: "item",
				item: {
					...entry.item,
					status: "stale",
					completedAtMs: Date.now(),
				},
				turnId: entry.turnId,
			});
		}
	}

	private approvalRequested(
		params: Record<string, unknown>,
		turnId: string,
	): void {
		const approvalId = text(params.approvalId);
		const requirement = parseRequirement(params.currentRequirementId);
		const choices = parseChoices(params.availableChoices);
		if (!approvalId || !requirement || choices.length === 0) return;
		if (this.settled.has(approvalId)) return;
		const subject = parseSubject(params.subject);
		const toolName = text(params.toolName) ?? "Tool";
		const rawArgs = text(params.rawArgs);
		const resolvedTurnId = turnId || text(params.turnId) || "unattributed";
		const existing = this.pending.get(approvalId);
		if (existing?.type === "approval") {
			if (requirement.sourceIndex < existing.requirement.sourceIndex) return;
			if (
				existing.key ===
				approvalKey(requirement, choices, subject, toolName, rawArgs)
			)
				return;
		}
		const startedAtMs =
			existing?.type === "approval" ? existing.item.startedAtMs : Date.now();
		const reason = text(params.reviewerReason);
		const detail = approvalDetail(subject, requirement, rawArgs);
		const item: ApprovalRequest = {
			id: approvalId,
			kind: "approval_request",
			startedAtMs,
			targetItemId: text(params.itemId) ?? null,
			title: approvalTitle(toolName, subject, requirement),
			...(detail ? { detail } : {}),
			...(reason ? { reason } : {}),
			options: toOptions(choices),
			status: "pending",
		};
		this.pending.set(approvalId, {
			type: "approval",
			item,
			turnId: resolvedTurnId,
			toolName,
			rawArgs,
			requirement,
			choices,
			key: approvalKey(requirement, choices, subject, toolName, rawArgs),
		});
		this.emit({ kind: "item", item, turnId: resolvedTurnId });
	}

	private approvalUpdated(params: Record<string, unknown>): void {
		const approvalId = text(params.approvalId);
		if (!approvalId) return;
		const existing = this.pending.get(approvalId);
		if (!existing || existing.type !== "approval") return;
		const choices = parseChoices(params.availableChoices);
		const requirement = parseRequirement(params.currentRequirementId);
		if (
			choices.length === 0 ||
			!requirement ||
			requirement.approvalId !== approvalId ||
			!isRecord(params.subject) ||
			!text(params.subject.kind)
		)
			return;
		if (requirement.sourceIndex < existing.requirement.sourceIndex) return;
		const subject = parseSubject(params.subject);
		const key = approvalKey(
			requirement,
			choices,
			subject,
			existing.toolName,
			existing.rawArgs,
		);
		if (key === existing.key) return;
		const detail = approvalDetail(subject, requirement, existing.rawArgs);
		const item: ApprovalRequest = {
			...existing.item,
			title: approvalTitle(existing.toolName, subject, requirement),
			...(detail ? { detail } : {}),
			options: toOptions(choices),
			status: "pending",
		};
		this.pending.set(approvalId, {
			...existing,
			item,
			requirement,
			choices,
			key,
		});
		this.emit({ kind: "item", item, turnId: existing.turnId });
	}

	private approvalResolved(params: Record<string, unknown>): void {
		const approvalId = text(params.approvalId);
		if (!approvalId) return;
		this.settled.add(approvalId);
		const existing = this.pending.get(approvalId);
		if (!existing || existing.type !== "approval") return;
		this.pending.delete(approvalId);
		this.emit({
			kind: "item",
			item: {
				...existing.item,
				status: "answered",
				decision: resolvedDecision(
					text(params.decision),
					text(params.policyResult),
				),
				completedAtMs: Date.now(),
			},
			turnId: existing.turnId,
		});
	}

	private userInputRequested(
		params: Record<string, unknown>,
		turnId: string,
	): void {
		const userInputId = text(params.userInputId);
		const questions = parseQuestions(params.questions);
		if (!userInputId || questions.length === 0) return;
		if (this.settled.has(userInputId)) return;
		const resolvedTurnId = turnId || text(params.turnId) || "unattributed";
		const existing = this.pending.get(userInputId);
		const key = JSON.stringify(questions);
		if (existing?.type === "userInput" && existing.key === key) return;
		const message =
			questions.length === 1
				? (questions[0]?.question ?? "")
				: "Please answer the following questions.";
		const item: ApprovalRequest = {
			id: userInputId,
			kind: "approval_request",
			startedAtMs:
				existing?.type === "userInput" ? existing.item.startedAtMs : Date.now(),
			targetItemId: text(params.itemId) ?? null,
			title: message,
			form: { message, fields: questionFields(questions) },
			status: "pending",
		};
		this.pending.set(userInputId, {
			type: "userInput",
			item,
			turnId: resolvedTurnId,
			questions,
			key,
		});
		this.emit({ kind: "item", item, turnId: resolvedTurnId });
	}

	private userInputSettled(params: Record<string, unknown>): void {
		const userInputId = text(params.userInputId);
		if (!userInputId) return;
		this.settled.add(userInputId);
		const existing = this.pending.get(userInputId);
		if (!existing || existing.type !== "userInput") return;
		this.pending.delete(userInputId);
		const outcome = text(params.outcome);
		const { status, decision } = this.settledDecision(
			existing,
			params,
			outcome,
		);
		this.emit({
			kind: "item",
			item: {
				...existing.item,
				status,
				...(decision ? { decision } : {}),
				completedAtMs: Date.now(),
			},
			turnId: existing.turnId,
		});
	}

	private settledDecision(
		pending: UserInputPending,
		params: Record<string, unknown>,
		outcome: string | undefined,
	): { status: ApprovalRequest["status"]; decision?: Decision } {
		if (outcome === "cancelled" || outcome === "interrupted") {
			return { status: "answered", decision: { type: "cancel" } };
		}
		if (outcome === "timedOut" || outcome === "aborted") {
			return { status: "stale" };
		}
		const values: Record<string, string | string[]> = {};
		if (Array.isArray(params.answers)) {
			for (const entry of params.answers) {
				if (!isRecord(entry)) continue;
				const questionId = text(entry.questionId);
				if (!questionId) continue;
				if (typeof entry.selectedLabel === "string") {
					values[questionId] = entry.selectedLabel;
				} else if (Array.isArray(entry.selectedLabels)) {
					values[questionId] = entry.selectedLabels.filter(
						(label): label is string => typeof label === "string",
					);
				} else if (typeof entry.freeText === "string") {
					values[`${questionId}_other`] = entry.freeText;
				}
				if (
					typeof entry.note === "string" &&
					values[`${questionId}_other`] === undefined
				) {
					values[`${questionId}_other`] = entry.note;
				}
			}
		}
		if (outcome === "clarified" && isRecord(params.clarification)) {
			const content = text(params.clarification.content);
			const first = pending.questions[0];
			if (content && first) values[`${first.id}_other`] = content;
		}
		return { status: "answered", decision: { type: "form", values } };
	}

	private pickChoice(choices: Choice[], decision: Decision): Choice | null {
		switch (decision.type) {
			case "option":
				return (
					choices.find((choice) => choice.choiceId === decision.optionId) ??
					null
				);
			case "accept":
				return (
					choices.find(
						(choice) =>
							choice.decision === "approved" && choice.scope === "once",
					) ?? null
				);
			case "accept_for_session":
				return (
					choices.find(
						(choice) =>
							choice.decision === "approvedForSession" &&
							choice.scope === "session",
					) ?? null
				);
			case "decline":
				return (
					choices.find(
						(choice) => choice.decision === "denied" && choice.scope === "once",
					) ?? null
				);
			case "cancel":
				return (
					choices.find(
						(choice) => choice.decision === "abort" && choice.scope === "once",
					) ?? null
				);
			case "form":
				return null;
		}
	}

	private buildAnswers(
		questions: Question[],
		values: Record<string, string | string[]>,
	): Record<string, unknown>[] | null {
		const answers: Record<string, unknown>[] = [];
		for (const question of questions) {
			const raw = values[question.id];
			const picks = (Array.isArray(raw) ? raw : raw ? [raw] : [])
				.map((pick) => pick.trim())
				.filter(Boolean);
			const rawOther = values[`${question.id}_other`];
			const other = typeof rawOther === "string" ? rawOther.trim() : "";
			if (other.length > 500) return null;
			if (
				picks.some((pick) => !question.options.some((o) => o.label === pick))
			) {
				return null;
			}
			if (question.mode === "single") {
				if (picks.length > 1) return null;
				if (picks.length === 1) {
					answers.push({
						questionId: question.id,
						selectedLabel: picks[0],
						...(other ? { note: other } : {}),
					});
				} else if (other) {
					answers.push({ questionId: question.id, freeText: other });
				} else {
					return null;
				}
				continue;
			}
			const min = question.minSelections ?? 1;
			const max = question.maxSelections ?? question.options.length;
			if (picks.length > 0) {
				if (picks.length < min || picks.length > max) return null;
				answers.push({
					questionId: question.id,
					selectedLabels: picks,
					...(other ? { note: other } : {}),
				});
			} else if (other) {
				answers.push({ questionId: question.id, freeText: other });
			} else if (min === 0) {
				answers.push({ questionId: question.id, selectedLabels: [] });
			} else {
				return null;
			}
		}
		return answers;
	}
}
