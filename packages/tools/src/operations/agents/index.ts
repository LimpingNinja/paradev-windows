import type { AnyOperation } from "../../operation";
import { agentsCreate } from "./create";
import { agentsExplain } from "./explain";
import { agentsList } from "./list";
import { agentsModels } from "./models";
import { agentsProfiles } from "./profiles";
import { agentsRead } from "./read";
import { agentsWait } from "./wait";

export const AGENTS_OPERATIONS: AnyOperation[] = [
	agentsCreate,
	agentsList,
	agentsRead,
	agentsWait,
	agentsExplain,
	agentsProfiles,
	agentsModels,
];
