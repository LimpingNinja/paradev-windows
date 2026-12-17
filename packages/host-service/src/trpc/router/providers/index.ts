import { manageProvider } from "@superset/agent-setup";
import { z } from "zod";
import {
	providerQuota,
	providerSnapshot,
	refreshProviders,
} from "../../../chat-v3/providers";
import { queryProcedure, router } from "../../index";
import { localManagement, previewCatalog, stage } from "./catalog";
import { previewPack, stagePack } from "./pack";

export const providersRouter = router({
	previewCatalog,
	stage,
	previewPack,
	stagePack,
	list: queryProcedure.query(({ ctx }) => ({
		...providerSnapshot(ctx.db),
		canManage:
			ctx.isLocalCaller === true &&
			process.env.SUPERSET_HOST_RUN_MODE !== "sandbox",
	})),
	manage: localManagement
		.input(
			z.strictObject({
				id: z.string().min(1).max(80),
				digest: z.string().min(1).max(128),
				expectedActiveDigest: z.string().min(1).max(128).nullable().optional(),
				action: z.enum([
					"install",
					"update",
					"enable",
					"disable",
					"rollback",
					"remove",
				]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await manageProvider(input);
			refreshProviders(ctx.db);
			return { ...providerSnapshot(ctx.db), canManage: true };
		}),
	quota: queryProcedure
		.meta({ timeoutMs: 30000 })
		.input(
			z
				.strictObject({
					ids: z.array(z.string().min(1).max(80)).max(128).optional(),
				})
				.optional(),
		)
		.query(({ ctx, input }) => providerQuota(ctx.db, input?.ids)),
});
