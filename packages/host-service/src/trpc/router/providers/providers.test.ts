import { afterEach, describe, expect, it } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	generateProviderSigningKey,
	listProviderVersions,
	manageProvider,
	packProvider,
} from "@superset/agent-setup";
import type { TRPCError } from "@trpc/server";
import type { HostServiceContext } from "../../../types";
import { providersRouter } from "./index";
import { MAX_PROVIDER_PACK_BYTES } from "./pack";

const saved = {
	home: process.env.SUPERSET_HOME_DIR,
	runMode: process.env.SUPERSET_HOST_RUN_MODE,
};
let home: string | undefined;

function callerFor(context: Partial<HostServiceContext>) {
	home = mkdtempSync(join(tmpdir(), "providers-router-"));
	process.env.SUPERSET_HOME_DIR = home;
	process.env.SUPERSET_HOST_RUN_MODE = "local";
	return providersRouter.createCaller({
		isAuthenticated: true,
		isLocalCaller: true,
		db: {},
		...context,
	} as HostServiceContext);
}

afterEach(() => {
	if (saved.home === undefined) delete process.env.SUPERSET_HOME_DIR;
	else process.env.SUPERSET_HOME_DIR = saved.home;
	if (saved.runMode === undefined) delete process.env.SUPERSET_HOST_RUN_MODE;
	else process.env.SUPERSET_HOST_RUN_MODE = saved.runMode;
	if (home) rmSync(home, { recursive: true, force: true });
	home = undefined;
});

describe("providers management is owners-only", () => {
	it("reports canManage to a local owner only", async () => {
		expect((await callerFor({}).list()).canManage).toBe(true);
		expect((await callerFor({ isLocalCaller: false }).list()).canManage).toBe(
			false,
		);
		expect(
			(await callerFor({ isLocalCaller: undefined }).list()).canManage,
		).toBe(false);
	});

	it.each([
		["through the relay", false],
		["of unknown origin", undefined],
	])("refuses manage from a caller %s", async (_name, isLocalCaller) => {
		const error = (await callerFor({ isLocalCaller })
			.manage({
				id: "example.studio",
				digest: "sha256:abc",
				action: "install",
			})
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("FORBIDDEN");
	});

	it("refuses a new install from a relayed caller, expected digest or not", async () => {
		const error = (await callerFor({ isLocalCaller: false })
			.manage({
				id: "example.studio",
				digest: `sha256:${"a".repeat(64)}`,
				expectedActiveDigest: null,
				action: "install",
			})
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("FORBIDDEN");
	});

	it("passes expectedActiveDigest from a local owner to the installer", async () => {
		const error = (await callerFor({})
			.manage({
				id: "example.studio",
				digest: `sha256:${"a".repeat(64)}`,
				expectedActiveDigest: null,
				action: "install",
			})
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).not.toBe("BAD_REQUEST");
		expect(error.message).toContain("not staged");
	});

	it("refuses catalog staging from a relayed caller before any fetch", async () => {
		const error = (await callerFor({ isLocalCaller: false })
			.previewCatalog({ url: "https://example.com/catalog.json" })
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("FORBIDDEN");
	});

	it("refuses an unauthenticated caller", async () => {
		const error = (await callerFor({ isAuthenticated: false })
			.manage({
				id: "example.studio",
				digest: "sha256:abc",
				action: "disable",
			})
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("UNAUTHORIZED");
	});
});

let packSource: string | undefined;

async function makePack(options: { signed?: boolean } = {}) {
	packSource = mkdtempSync(join(tmpdir(), "providers-pack-src-"));
	const dir = join(packSource, "src");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "provider.json"),
		`${JSON.stringify(
			{
				format: 1,
				api: 1,
				id: "example.studio",
				harness: "example-studio",
				version: "1.0.0",
				label: "Example Studio",
				description: "A test provider",
				publisher: "example",
				binary: "example-agent",
				capabilities: ["chat", "models"],
				access: ["workspace", "usage"],
				engine: { kind: "worker", entry: "worker.mjs" },
			},
			null,
			"\t",
		)}\n`,
	);
	writeFileSync(join(dir, "worker.mjs"), "export {};\n");
	const key = options.signed ? generateProviderSigningKey() : undefined;
	const packed = await packProvider(dir, {
		outFile: join(packSource, "example.studio-1.0.0.pack.json"),
		privateKeyPem: key?.privateKeyPem,
	});
	return {
		content: readFileSync(packed.packPath, "utf8"),
		digest: packed.digest,
	};
}

afterEach(() => {
	if (packSource) rmSync(packSource, { recursive: true, force: true });
	packSource = undefined;
});

describe("local pack import", () => {
	it("previews an unsigned pack offline and stages nothing", async () => {
		const caller = callerFor({});
		const pack = await makePack();
		const preview = await caller.previewPack({ content: pack.content });
		expect(preview).toMatchObject({
			id: "example.studio",
			label: "Example Studio",
			version: "1.0.0",
			publisher: "example",
			binary: "example-agent",
			access: ["workspace", "usage"],
			digest: pack.digest,
			trust: "unsigned",
		});
		expect(preview.sizeBytes).toBe(pack.content.length);
		expect(listProviderVersions(home)).toEqual([]);
	});

	it("refuses to stage an unsigned pack without explicit trust", async () => {
		const caller = callerFor({});
		const pack = await makePack();
		const error = (await caller
			.stagePack({ content: pack.content, expectedDigest: pack.digest })
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("BAD_REQUEST");
		expect(error.message).toContain("not signed");
		expect(listProviderVersions(home)).toEqual([]);
	});

	it("refuses to stage when the pack changed after preview", async () => {
		const caller = callerFor({});
		const pack = await makePack();
		const error = (await caller
			.stagePack({
				content: pack.content,
				expectedDigest: `sha256:${"0".repeat(64)}`,
				trustUnsigned: true,
			})
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("CONFLICT");
		expect(listProviderVersions(home)).toEqual([]);
	});

	it("stages an unsigned pack after trust, ready for the install consent", async () => {
		const caller = callerFor({});
		const pack = await makePack();
		const staged = await caller.stagePack({
			content: pack.content,
			expectedDigest: pack.digest,
			trustUnsigned: true,
		});
		expect(staged).toEqual({ id: "example.studio", digest: pack.digest });
		const versions = listProviderVersions(home);
		expect(versions).toHaveLength(1);
		expect(versions[0]).toMatchObject({
			digest: pack.digest,
			state: "staged",
			source: "local",
		});
		await manageProvider(
			{
				id: "example.studio",
				digest: pack.digest,
				expectedActiveDigest: null,
				action: "install",
			},
			home,
		);
		expect(listProviderVersions(home)[0]?.state).toBe("active");
	});

	it("never trusts a signed pack whose publisher key is not held", async () => {
		const caller = callerFor({});
		const pack = await makePack({ signed: true });
		const preview = await caller.previewPack({ content: pack.content });
		expect(preview.trust).toBe("untrusted-signed");
		const error = (await caller
			.stagePack({
				content: pack.content,
				expectedDigest: pack.digest,
				trustUnsigned: true,
			})
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("BAD_REQUEST");
		expect(error.message).toContain("trust");
		expect(listProviderVersions(home)).toEqual([]);
	});

	it("rejects content that is not a provider pack", async () => {
		const caller = callerFor({});
		const error = (await caller
			.previewPack({ content: "this is not a pack" })
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("BAD_REQUEST");
		expect(listProviderVersions(home)).toEqual([]);
	});

	it("rejects an oversized pack before parsing it", async () => {
		const caller = callerFor({});
		const error = (await caller
			.previewPack({ content: "x".repeat(MAX_PROVIDER_PACK_BYTES + 1) })
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(error.code).toBe("BAD_REQUEST");
	});

	it("refuses pack import from a relayed caller", async () => {
		const pack = await makePack();
		const previewError = (await callerFor({ isLocalCaller: false })
			.previewPack({ content: pack.content })
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(previewError.code).toBe("FORBIDDEN");
		const stageError = (await callerFor({ isLocalCaller: false })
			.stagePack({
				content: pack.content,
				expectedDigest: pack.digest,
				trustUnsigned: true,
			})
			.catch((thrown: unknown) => thrown)) as TRPCError;
		expect(stageError.code).toBe("FORBIDDEN");
	});
});
