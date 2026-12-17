import {
	type ChatSelections,
	type SelectionCategory,
	selectionCategoryOf,
} from "@superset/chat/core";
import type { SessionConfigOption } from "@superset/chat/protocol";
import type { AcpHooks } from "./hooks";

type Active = { modelId: string; effortId?: string };

function offered(
	option: SessionConfigOption | undefined,
	value: string | undefined,
) {
	return !!value && option?.options.some((entry) => entry.id === value);
}

export class StrictSelections {
	private options: SessionConfigOption[] = [];
	private active?: Active;
	private invalidations = 0;
	private expected?: Active;
	private failed?: string;
	private tail: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly policy: NonNullable<AcpHooks["strictSelections"]>,
		private readonly request: (
			configId: string | null,
			value: string,
		) => Promise<void>,
		private readonly notice: (message: string) => void,
	) {}

	enqueue<T>(apply: () => Promise<T>): Promise<T> {
		const result = this.tail.then(apply);
		this.tail = result.catch(() => undefined);
		return result;
	}

	invalidate() {
		this.invalidations++;
		this.active = undefined;
	}

	private option(category: SelectionCategory) {
		return this.options.find(
			(entry) => selectionCategoryOf(entry) === category,
		);
	}

	report(options: SessionConfigOption[]) {
		this.options = options;
		this.active = undefined;
		const model = this.option("model");
		const effort = this.option("thought_level");
		const modelId = model?.currentValue;
		const effortId = effort?.currentValue;
		if (!modelId || !offered(model, modelId)) return;
		if (
			options.some((option) => {
				const kind = selectionCategoryOf(option);
				return (
					(kind === "model" && option !== model) ||
					(kind === "thought_level" && option !== effort)
				);
			})
		)
			return;
		try {
			if (
				(effort || this.policy.requiresEffort(modelId)) &&
				!offered(effort, effortId)
			)
				return;
		} catch {
			return;
		}
		this.active = { modelId, effortId };
	}

	get error(): string | undefined {
		if (this.failed) return this.failed;
		if (
			!this.active ||
			this.active.modelId !== this.expected?.modelId ||
			this.active.effortId !== this.expected.effortId
		)
			return "The agent did not confirm the selected model and effort. Check the settings and retry.";
		return undefined;
	}

	private refuse(value: string): false {
		this.failed = `The agent did not confirm "${value}" with the selected model and effort. Check the settings and retry.`;
		this.notice(this.failed);
		return false;
	}

	async change(configId: string | null, value: string): Promise<boolean> {
		const option = this.options.find((entry) => entry.id === configId);
		const category = option && selectionCategoryOf(option);
		if (category === "model") {
			if (this.expected?.modelId !== value) this.expected = { modelId: value };
		} else if (category === "thought_level") {
			if (!this.expected || this.active?.modelId !== this.expected.modelId)
				return this.refuse(value);
			this.expected = { ...this.expected, effortId: value };
		} else if (
			this.error &&
			((configId !== null && category !== "mode") || !this.expected)
		) {
			return this.refuse(value);
		}
		if (configId !== null && !offered(option, value)) return this.refuse(value);
		const before = this.options;
		const invalidations = this.invalidations;
		try {
			await this.request(configId, value);
		} catch {
			return this.refuse(value);
		}
		if (category === "mode" || configId === null) {
			if (
				this.active &&
				this.expected &&
				(this.active.modelId !== this.expected.modelId ||
					(this.expected.effortId !== undefined &&
						this.active.effortId !== this.expected.effortId))
			)
				return this.refuse(value);
			const accepted =
				configId === null
					? this.option("mode")
					: this.options.find((entry) => entry.id === configId);
			if ((configId !== null || accepted) && accepted?.currentValue !== value)
				return this.refuse(value);
			this.failed = undefined;
			return true;
		}
		if (invalidations !== this.invalidations) return this.refuse(value);
		if (
			before === this.options ||
			!this.active ||
			this.active.modelId !== this.expected?.modelId
		)
			return this.refuse(value);
		const accepted = this.options.find((entry) => entry.id === configId);
		if (accepted?.currentValue !== value) return this.refuse(value);
		if (category === "model" && !this.expected.effortId)
			this.expected = this.active;
		if (this.active.effortId !== this.expected.effortId)
			return this.refuse(value);
		this.failed = undefined;
		return true;
	}

	async start(
		wanted: ChatSelections,
		modes?: { currentModeId?: string; availableModes?: { id: string }[] },
	): Promise<ChatSelections> {
		this.expected = this.active;
		const taken: ChatSelections = {};
		const model = this.option("model");
		if (
			wanted.modelId &&
			(this.active?.modelId !== wanted.modelId || this.failed)
		) {
			if (!model || !(await this.change(model.id, wanted.modelId))) {
				this.expected = { modelId: wanted.modelId, effortId: wanted.effortId };
				if (!model) this.refuse(wanted.modelId);
				return taken;
			}
		}
		if (!this.active) {
			this.refuse(wanted.modelId ?? "model");
			return taken;
		}
		if (wanted.modelId) taken.modelId = wanted.modelId;
		if (wanted.effortId && this.active.effortId !== wanted.effortId) {
			const effort = this.option("thought_level");
			if (!effort) {
				this.expected = { ...this.active, effortId: wanted.effortId };
				this.refuse(wanted.effortId);
			}
			if (!effort || !(await this.change(effort.id, wanted.effortId)))
				return this.active?.modelId === taken.modelId ? taken : {};
		}
		if (wanted.effortId) taken.effortId = wanted.effortId;
		const fast = this.option("fast");
		if (wanted.fast && fast && offered(fast, wanted.fast)) {
			if (
				fast.currentValue !== wanted.fast &&
				!(await this.change(fast.id, wanted.fast))
			)
				return {};
			taken.fast = wanted.fast;
		}
		const mode = this.option("mode");
		if (
			wanted.modeId &&
			(mode
				? offered(mode, wanted.modeId)
				: modes?.currentModeId === wanted.modeId ||
					modes?.availableModes?.some((entry) => entry.id === wanted.modeId))
		) {
			if (
				(mode?.currentValue ?? modes?.currentModeId) !== wanted.modeId &&
				!(await this.change(mode?.id ?? null, wanted.modeId))
			)
				return {};
			taken.modeId = wanted.modeId;
		}
		return this.error ? {} : taken;
	}
}
