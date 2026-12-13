export interface PackageManagerDetectResult {
	installed: boolean;
	version: string | null;
	manager: "brew" | "winget";
}

export interface DetectPackageManagerDeps {
	platform: NodeJS.Platform;
	run: (command: string, args: string[]) => Promise<string>;
}

export async function detectPackageManager({
	platform,
	run,
}: DetectPackageManagerDeps): Promise<PackageManagerDetectResult> {
	const manager = platform === "win32" ? "winget" : "brew";
	try {
		const stdout = await run(manager, ["--version"]);
		const version =
			manager === "winget"
				? (stdout.trim().match(/^v?(\S+)/)?.[1] ?? null)
				: (stdout.match(/Homebrew (\S+)/)?.[1] ?? null);
		return { installed: true, version, manager };
	} catch {
		return { installed: false, version: null, manager };
	}
}
