import { serveProvider } from "../../packages/chat-runtime/src/providerWorker";
import { museHistory } from "./src/history";
import {
	listMuseModelIds,
	MUSE_FALLBACK_MODELS,
	museCatalog,
} from "./src/models";
import { MuseAdapter } from "./src/museAdapter";
import { fetchMuseAccounts } from "./src/quota";

serveProvider({
	createAdapter: (ctx) =>
		new MuseAdapter({
			fallbackModels: MUSE_FALLBACK_MODELS,
			resolveAttachment: ctx.resolveAttachment,
			pluginMcpServers: ctx.pluginMcpServers,
			launch: async () => ({ command: ctx.command, env: ctx.env }),
			listModelIds: (cwd) =>
				listMuseModelIds(cwd, { command: ctx.command, env: ctx.env }),
		}),
	models: async (ctx) =>
		museCatalog({ command: ctx.command, env: ctx.env, cwd: ctx.cwd }),
	quota: async (ctx) =>
		fetchMuseAccounts({ command: ctx.command, env: ctx.env }),
	history: async (ctx, { days, cutoffMs }) =>
		museHistory({
			days: days ?? 30,
			cutoffMs: cutoffMs ?? 0,
			env: ctx.env,
		}),
});
