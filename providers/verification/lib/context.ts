import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packProvider } from "../../../packages/agent-setup/src/provider-store";
import { buildProviderDir } from "../../build";

export const PROVIDER_ID = "example.studio";
export const HARNESS = "example-studio";
export const NATIVE_SESSION_PREFIX = "example-native-";

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "..", "..", "..");
export const providersRoot = join(repoRoot, "providers");

export type Runtime = { label: string; path: string; version: string | null };

export type VerificationContext = {
	home: string;
	scratch: string;
	chatDataDir: string;
	distCopy: string;
	packCopy: string;
	digest: string;
	runtimes: Runtime[];
	cleanup: () => void;
};

function runtimeVersion(path: string): Promise<string | null> {
	return new Promise((resolve) => {
		let text = "";
		let settled = false;
		const done = (value: string | null) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		try {
			const child = spawn(path, ["--version"], {
				env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
				windowsHide: true,
			});
			const timer = setTimeout(() => child.kill(), 15_000);
			timer.unref?.();
			child.stdout?.setEncoding("utf8");
			child.stderr?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				text += chunk;
			});
			child.stderr?.on("data", (chunk: string) => {
				text += chunk;
			});
			child.on("error", () => {
				clearTimeout(timer);
				done(null);
			});
			child.on("close", () => {
				clearTimeout(timer);
				done(text.trim().split(/\r?\n/)[0]?.slice(0, 120) || null);
			});
		} catch {
			done(null);
		}
	});
}

export async function discoverRuntimes(): Promise<{
	runtimes: Runtime[];
	missing: { label: string; path: string }[];
	skipped: string[];
}> {
	const runtimes: Runtime[] = [
		{
			label: "host (process.execPath)",
			path: process.execPath,
			version: await runtimeVersion(process.execPath),
		},
	];
	const missing: { label: string; path: string }[] = [];
	const skipped: string[] = [];
	for (const [label, envName] of [
		["node22 (PROBE_NODE)", "PROBE_NODE"],
		["electron-as-node (PROBE_ELECTRON)", "PROBE_ELECTRON"],
	] as const) {
		const path = process.env[envName]?.trim();
		if (!path) {
			skipped.push(`${envName} is not set`);
			continue;
		}
		if (!existsSync(path)) {
			missing.push({ label, path });
			continue;
		}
		runtimes.push({ label, path, version: await runtimeVersion(path) });
	}
	return { runtimes, missing, skipped };
}

export async function createContext(): Promise<VerificationContext> {
	const scratch = mkdtempSync(join(tmpdir(), "provider verification "));
	const home = join(scratch, "home");
	const distCopy = join(scratch, "dist", PROVIDER_ID);
	const packCopy = join(scratch, "packs", `${PROVIDER_ID}-1.0.0.pack.json`);
	mkdirSync(home, { recursive: true });
	mkdirSync(dirname(packCopy), { recursive: true });
	const outcome = await buildProviderDir(
		join(providersRoot, "example"),
		join(scratch, "dist"),
		true,
	);
	if (outcome.kind !== "built") {
		throw new Error("example build was skipped while creating the context");
	}
	const packed = await packProvider(distCopy, { outFile: packCopy });
	if (packed.signed || packed.digest !== outcome.digest) {
		throw new Error(
			`fresh pack ${packCopy} does not match the build digest ${outcome.digest}`,
		);
	}
	const { runtimes } = await discoverRuntimes();
	return {
		home,
		scratch,
		chatDataDir: join(scratch, "chat-data"),
		distCopy,
		packCopy,
		digest: packed.digest,
		runtimes,
		cleanup: () => {
			try {
				rmSync(scratch, {
					recursive: true,
					force: true,
					maxRetries: 30,
					retryDelay: 200,
				});
			} catch (error) {
				console.warn(
					`scratch cleanup deferred (${error instanceof Error ? error.message : String(error)}): ${scratch}`,
				);
			}
		},
	};
}
