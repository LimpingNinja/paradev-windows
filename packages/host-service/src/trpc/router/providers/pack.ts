import {
	ProviderStoreError,
	parsePack,
	resolvePackageTrust,
	SIGNATURE_FILE,
	stageProviderPack,
} from "@superset/agent-setup";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { localManagement } from "./catalog";

export const MAX_PROVIDER_PACK_BYTES = 32 * 1024 * 1024;

const packContent = z
	.string()
	.min(1)
	.max(
		MAX_PROVIDER_PACK_BYTES,
		`A provider pack must be at most ${MAX_PROVIDER_PACK_BYTES} bytes.`,
	);

type ParsedPack = ReturnType<typeof parsePack>;
export type ProviderPackTrust = "unsigned" | "trusted" | "untrusted-signed";

function badRequest(error: unknown): TRPCError {
	if (error instanceof TRPCError) return error;
	if (error instanceof ProviderStoreError) {
		return new TRPCError({ code: "BAD_REQUEST", message: error.message });
	}
	return new TRPCError({
		code: "BAD_REQUEST",
		message:
			error instanceof Error
				? error.message
				: "This file is not a valid provider pack.",
	});
}

function parsePackContent(content: string): { pkg: ParsedPack; bytes: Buffer } {
	const bytes = Buffer.from(content, "utf8");
	if (bytes.length > MAX_PROVIDER_PACK_BYTES) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `A provider pack must be at most ${MAX_PROVIDER_PACK_BYTES} bytes.`,
		});
	}
	try {
		return { pkg: parsePack(bytes), bytes };
	} catch (error) {
		throw badRequest(error);
	}
}

function packTrust(pkg: ParsedPack): {
	trust: ProviderPackTrust;
	trustDetail?: string;
} {
	if (!pkg.files.has(SIGNATURE_FILE)) {
		try {
			resolvePackageTrust(pkg, { trustLocal: true });
		} catch (error) {
			throw badRequest(error);
		}
		return { trust: "unsigned" };
	}
	try {
		resolvePackageTrust(pkg, {});
		return { trust: "trusted" };
	} catch (error) {
		return {
			trust: "untrusted-signed",
			trustDetail:
				error instanceof Error
					? error.message
					: "This pack is signed by a publisher this host does not trust.",
		};
	}
}

export const previewPack = localManagement
	.input(z.strictObject({ content: packContent }))
	.mutation(async ({ input }) => {
		const { pkg, bytes } = parsePackContent(input.content);
		const { trust, trustDetail } = packTrust(pkg);
		const m = pkg.manifest;
		return {
			id: m.id,
			harness: m.harness,
			label: m.label,
			description: m.description,
			version: m.version,
			publisher: m.publisher,
			binary: m.binary,
			...(m.minVersion ? { minVersion: m.minVersion } : {}),
			capabilities: m.capabilities,
			access: m.access,
			digest: pkg.digest,
			sizeBytes: bytes.length,
			trust,
			...(trustDetail ? { trustDetail } : {}),
		};
	});

export const stagePack = localManagement
	.input(
		z.strictObject({
			content: packContent,
			expectedDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
			trustUnsigned: z.boolean().optional(),
		}),
	)
	.mutation(async ({ ctx, input }) => {
		const { pkg, bytes } = parsePackContent(input.content);
		if (pkg.digest !== input.expectedDigest) {
			throw new TRPCError({
				code: "CONFLICT",
				message:
					"This pack changed after it was previewed, so nothing was staged. Preview it again and confirm the new digest.",
			});
		}
		const signed = pkg.files.has(SIGNATURE_FILE);
		if (!signed && input.trustUnsigned !== true) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message:
					"This pack is not signed. Confirm that you trust its publisher before staging it.",
			});
		}
		let staged: Awaited<ReturnType<typeof stageProviderPack>>;
		try {
			staged = await stageProviderPack(
				bytes,
				signed ? {} : { trustLocal: true },
			);
		} catch (error) {
			throw badRequest(error);
		}
		const { refreshProviders } = await import("../../../chat-v3/providers");
		refreshProviders(ctx.db);
		return { id: staged.manifest.id, digest: staged.digest };
	});
