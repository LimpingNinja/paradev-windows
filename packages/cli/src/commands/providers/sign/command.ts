import fs from "node:fs";
import path from "node:path";
import { signProviderDirectory } from "@superset/agent-setup";
import { CLIError, positional, string } from "@superset/cli-framework";
import { command } from "../../../lib/command";
import { runStore } from "../shared";

export default command({
	description:
		"Developer: write provider.sig.json into a provider folder, signing its content digest. Sign after the last edit, because any later change breaks the signature",
	skipMiddleware: true,
	args: [
		positional("path")
			.required()
			.desc("Provider folder that holds provider.json"),
	],
	options: {
		key: string().desc("Ed25519 private key PEM file (from providers keygen)"),
	},
	run: async ({ args, options }) => {
		const key = options.key as string | undefined;
		if (!key) throw new CLIError("--key is required.");
		const result = await runStore(() =>
			signProviderDirectory(
				path.resolve(args.path as string),
				fs.readFileSync(path.resolve(key), "utf8"),
			),
		);
		return {
			data: result,
			message: `Signed ${result.digest} with key ${result.keyId}. Signature written to ${result.signaturePath}. Machines must hold the matching public key: paradev providers trust add <publisher> --key <public-key.pem>`,
		};
	},
});
