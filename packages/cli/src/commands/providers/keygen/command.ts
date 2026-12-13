import fs from "node:fs";
import path from "node:path";
import { generateProviderSigningKey } from "@superset/agent-setup";
import { CLIError, string } from "@superset/cli-framework";
import { command } from "../../../lib/command";

export default command({
	description:
		"Developer: create an Ed25519 signing key pair for signing provider packs and catalogs. Keep the private key out of the package and out of git",
	skipMiddleware: true,
	options: {
		out: string().desc("Folder to write the key pair into"),
	},
	run: async ({ options }) => {
		const out = options.out as string | undefined;
		if (!out) throw new CLIError("--out is required.");
		const dir = path.resolve(out);
		const privatePath = path.join(dir, "provider-signing-key.pem");
		const publicPath = path.join(dir, "provider-signing-key.pub.pem");
		if (fs.existsSync(privatePath) || fs.existsSync(publicPath)) {
			throw new CLIError(
				`A signing key already exists in ${dir}, so it was left alone. Pick another --out folder for a second key.`,
			);
		}
		const key = generateProviderSigningKey();
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(privatePath, key.privateKeyPem, {
			flag: "wx",
			mode: 0o600,
		});
		fs.writeFileSync(publicPath, key.publicKeyPem, { flag: "wx" });
		return {
			data: {
				keyId: key.keyId,
				privateKey: privatePath,
				publicKey: publicPath,
			},
			message: `Wrote signing key ${key.keyId}. Private key: ${privatePath} (keep it secret). Public key: ${publicPath} (give it to users for providers trust add).`,
		};
	},
});
