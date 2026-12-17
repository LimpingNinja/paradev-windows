import { serveProvider } from "../../packages/chat-runtime/src/providerWorker";
import { createDevinAdapter, discoverDevinAcpCatalog } from "./src/adapter";
import { devinHistory } from "./src/history";
import { discoverDevinCatalog } from "./src/models";
import { fetchDevinAccounts } from "./src/quota";

serveProvider({
	createAdapter: (ctx) => createDevinAdapter(ctx),
	models: (ctx, options) =>
		discoverDevinCatalog({
			command: ctx.command,
			env: ctx.env,
			cwd: ctx.cwd,
			surface: options?.surface,
			discoverAcp: () => discoverDevinAcpCatalog(ctx),
		}),
	quota: async (ctx) =>
		fetchDevinAccounts({ command: ctx.command, env: ctx.env }),
	history: async (ctx, { days, cutoffMs }) =>
		devinHistory({
			cutoffMs: cutoffMs ?? Date.now() - (days ?? 30) * 24 * 60 * 60_000,
			env: ctx.env,
		}),
});
