export const WINGET_GH_PACKAGE_ID = "GitHub.cli";
export const WINGET_GIT_PACKAGE_ID = "Git.Git";

export function wingetInstallArgs(packageId: string): string[] {
	return [
		"install",
		"--id",
		packageId,
		"-e",
		"--source",
		"winget",
		"--disable-interactivity",
	];
}

export interface WingetInstallDeps {
	packageId: string;
	run: (command: string, args: string[]) => Promise<unknown>;
	verify: () => Promise<boolean>;
}

export async function runWingetInstall({
	packageId,
	run,
	verify,
}: WingetInstallDeps): Promise<boolean> {
	try {
		await run("winget", wingetInstallArgs(packageId));
	} catch {
		return false;
	}
	return verify().catch(() => false);
}
