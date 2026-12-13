import { existsSync, renameSync, rmSync } from "node:fs";

/** Where {@link atomicReplace} parks the previous install while it swaps. */
export function backupRootFor(installRoot: string): string {
	return `${installRoot}.bak`;
}

/**
 * Delete a backup tree. Windows keeps the running superset.exe locked, so a
 * backup that holds it survives until the process exits; the next update
 * removes it then.
 */
function removeBackup(backupRoot: string): void {
	try {
		rmSync(backupRoot, { recursive: true, force: true });
	} catch (error) {
		if (process.platform !== "win32") throw error;
	}
}

/**
 * Swap `newRoot` into `installRoot` with a rename pair, restoring the old
 * tree if the second rename fails. With `keepBackup` the previous install
 * stays at {@link backupRootFor} so a caller that restarts a process out of
 * the new tree can roll back if that process never comes up.
 */
export function atomicReplace(
	installRoot: string,
	newRoot: string,
	options: { keepBackup?: boolean } = {},
): void {
	const backupRoot = backupRootFor(installRoot);
	if (existsSync(backupRoot)) {
		removeBackup(backupRoot);
		if (existsSync(backupRoot)) {
			throw new Error(
				`Cannot remove the previous install backup at ${backupRoot}. Close running paradev processes and retry.`,
			);
		}
	}
	if (existsSync(installRoot)) {
		renameSync(installRoot, backupRoot);
	}
	try {
		renameSync(newRoot, installRoot);
	} catch (error) {
		if (existsSync(backupRoot)) {
			renameSync(backupRoot, installRoot);
		}
		throw error;
	}
	if (!options.keepBackup) {
		removeBackup(backupRoot);
	}
}
