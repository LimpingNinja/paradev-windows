const WINDOWS_DRIVE_PREFIX = /^([A-Za-z]):/;

function isRemotePath(path: string): boolean {
	return path.startsWith("https://") || path.startsWith("http://");
}

export function isAbsoluteFilesystemPath(path: string): boolean {
	return (
		path.startsWith("/") ||
		path.startsWith("\\\\") ||
		/^[A-Za-z]:[\\/]/.test(path)
	);
}

export function toAbsoluteWorkspacePath(
	worktreePath: string,
	filePath: string,
): string {
	if (
		!filePath ||
		isRemotePath(filePath) ||
		isAbsoluteFilesystemPath(filePath)
	) {
		return filePath;
	}

	const normalizedRoot = worktreePath.replace(/[\\/]+$/, "");
	const normalizedFile = filePath.replace(/^[\\/]+/, "");
	return `${normalizedRoot}/${normalizedFile}`;
}

export function toRelativeWorkspacePath(
	worktreePath: string,
	filePath: string,
): string {
	if (
		!filePath ||
		isRemotePath(filePath) ||
		!isAbsoluteFilesystemPath(filePath)
	) {
		return filePath.replace(/^[\\/]+/, "");
	}

	const normalizedRoot = normalizeComparablePath(worktreePath);
	const normalizedFile = normalizeComparablePath(filePath);

	if (isSamePath(filePath, worktreePath)) {
		return ".";
	}

	if (isPathInside(worktreePath, filePath)) {
		return normalizedFile.slice(normalizedRoot.length + 1);
	}

	return filePath;
}

/** Collapse `.` and `..` segments so `/repo/../outside` can't pass a
 * `/repo` prefix check. Operates on an already-normalizeComparablePath'd
 * string; leading root ("" segment) is preserved and never popped. */
function collapseDotSegments(normalizedPath: string): string {
	const out: string[] = [];
	for (const segment of normalizedPath.split("/")) {
		if (segment === ".") continue;
		if (segment === "..") {
			if (out.length > 1 || (out.length === 1 && out[0] !== "")) {
				out.pop();
			}
			continue;
		}
		out.push(segment);
	}
	const joined = out.join("/");
	return joined === "" && normalizedPath.startsWith("/") ? "/" : joined;
}

export function isWithinWorkspacePath(
	worktreePath: string,
	path: string,
): boolean {
	const root = collapseDotSegments(comparablePathKey(worktreePath));
	const target = collapseDotSegments(comparablePathKey(path));
	return target === root || target.startsWith(`${root}/`);
}

function isWindowsStylePath(path: string): boolean {
	return /^[A-Za-z]:([\\/]|$)/.test(path) || /^(?:\\\\|\/\/)[^\\/]/.test(path);
}

/** Windows paths compare case-insensitively; POSIX paths compare exactly. */
function comparablePathKey(path: string): string {
	const normalized = normalizeComparablePath(path);
	if (!isWindowsStylePath(path)) return normalized;
	const key = normalized.toLowerCase();
	return key.startsWith("/") ? `/${key}` : key;
}

export function isSamePath(a: string, b: string): boolean {
	return comparablePathKey(a) === comparablePathKey(b);
}

/** True when `path` is strictly inside `directory`. */
export function isPathInside(directory: string, path: string): boolean {
	const directoryKey = comparablePathKey(directory);
	const pathKey = comparablePathKey(path);
	const prefix = directoryKey.endsWith("/") ? directoryKey : `${directoryKey}/`;
	return pathKey !== directoryKey && pathKey.startsWith(prefix);
}

export function shortenHomePath(
	path: string,
	homeDir: string | null | undefined,
): string {
	if (!homeDir || !isPathInside(homeDir, path)) return path;
	return `~${path.slice(homeDir.replace(/[\\/]+$/, "").length)}`;
}

export function getPathDirectory(path: string): string {
	const normalizedPath = path.replace(/[\\/]+$/, "");
	const index = Math.max(
		normalizedPath.lastIndexOf("/"),
		normalizedPath.lastIndexOf("\\"),
	);
	if (index === -1) return "";
	return index === 0
		? normalizedPath.slice(0, 1)
		: normalizedPath.slice(0, index);
}

export function normalizeComparablePath(path: string): string {
	return path
		.replace(/[\\/]+/g, "/")
		.replace(/\/$/, "")
		.replace(
			WINDOWS_DRIVE_PREFIX,
			(_, driveLetter: string) => `${driveLetter.toLowerCase()}:`,
		);
}
