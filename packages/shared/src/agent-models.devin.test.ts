import { describe, expect, it } from "bun:test";
import {
	AGENT_MODEL_LISTINGS,
	buildAgentEffortArgs,
	buildAgentModeArgs,
	buildAgentModelArgs,
	getAgentEfforts,
} from "./agent-models";

describe("Devin terminal models", () => {
	it("passes the selected model to devin", () => {
		expect(buildAgentModelArgs("devin", "swe-2-1-medium")).toEqual([
			"--model",
			"swe-2-1-medium",
		]);
	});

	it("lists terminal models over ACP in a dedicated process", () => {
		expect(AGENT_MODEL_LISTINGS.devin).toEqual({
			via: "acp",
			args: ["acp", "--process-model", "in-process"],
		});
	});

	it("selects a Devin terminal variant without a separate effort flag", () => {
		expect(buildAgentModelArgs("devin", "swe-2-1-medium", "xhigh")).toEqual([
			"--model",
			"swe-2-1-xhigh",
		]);
		expect(buildAgentEffortArgs("devin", "xhigh", "swe-2-1-medium")).toEqual(
			[],
		);
		expect(getAgentEfforts("devin", "adaptive")).toEqual([]);
	});

	it("only passes Devin terminal permission modes to the CLI", () => {
		expect(buildAgentModeArgs("devin", "smart")).toEqual([
			"--permission-mode",
			"smart",
		]);
		expect(buildAgentModeArgs("devin", "plan")).toEqual([]);
	});
});
