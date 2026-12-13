import fs from "node:fs";
import path from "node:path";
import {
	ProviderStoreError,
	resolvePackageTrust,
	verifyProviderDirectory,
	verifyProviderPackFile,
} from "@superset/agent-setup";
import { positional } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { homeOf, homeOption, runStore } from "../shared";

export default command({
	description:
		"Check a provider folder or pack file: manifest, file bounds, content digest, and whether this machine trusts its signature. Runs no provider code",
	skipMiddleware: true,
	args: [
		positional("path")
			.required()
			.desc("Provider folder, or pack file from providers pack"),
	],
	options: { home: homeOption() },
	run: async ({ args, options }) => {
		const target = path.resolve(args.path as string);
		const pkg = await runStore(() =>
			fs.lstatSync(target).isDirectory()
				? verifyProviderDirectory(target)
				: verifyProviderPackFile(target),
		);
		let trust: string;
		try {
			const resolved = resolvePackageTrust(pkg, {
				home: homeOf(options),
			});
			trust = resolved.keyId
				? `signed, key ${resolved.keyId}`
				: resolved.source;
		} catch (error) {
			trust =
				error instanceof ProviderStoreError
					? `not trusted here (${error.code})`
					: "not trusted here";
		}
		return {
			data: {
				id: pkg.manifest.id,
				version: pkg.manifest.version,
				publisher: pkg.manifest.publisher,
				harness: pkg.manifest.harness,
				digest: pkg.digest,
				trust,
				files: pkg.fileList,
			},
			message: `${pkg.manifest.id}@${pkg.manifest.version} is a valid package. Digest ${pkg.digest}. Trust on this machine: ${trust}.`,
		};
	},
});
