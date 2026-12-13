import fs from "node:fs";
import path from "node:path";
import { packProvider } from "@superset/agent-setup";
import { CLIError, positional, string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { runStore } from "../shared";

export default command({
	description:
		"Developer: pack a provider folder into one digest-addressed file for a signed catalog or an offline bundle",
	skipMiddleware: true,
	args: [
		positional("path")
			.required()
			.desc("Provider folder that holds provider.json"),
	],
	options: {
		out: string().desc("Pack file to write"),
		signKey: string().desc(
			"Ed25519 private key PEM file (from providers keygen). The signature goes in the pack, because the digest covers every other file",
		),
	},
	run: async ({ args, options }) => {
		const out = options.out as string | undefined;
		if (!out) throw new CLIError("--out is required.");
		const signKey = options.signKey as string | undefined;
		const packed = await runStore(() =>
			packProvider(path.resolve(args.path as string), {
				outFile: path.resolve(out),
				privateKeyPem: signKey
					? fs.readFileSync(path.resolve(signKey), "utf8")
					: undefined,
			}),
		);
		return {
			data: {
				id: packed.manifest.id,
				version: packed.manifest.version,
				publisher: packed.manifest.publisher,
				digest: packed.digest,
				size: packed.size,
				signed: packed.signed,
				pack: packed.packPath,
			},
			message: `Packed ${packed.manifest.id}@${packed.manifest.version} to ${packed.packPath}. Digest ${packed.digest}, ${packed.size} bytes${packed.signed ? ", signed" : ", unsigned (local approval will be required)"}.`,
		};
	},
});
